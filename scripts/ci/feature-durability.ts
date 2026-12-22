import { randomBytes, randomUUID } from "node:crypto";
import { prisma } from "@calcom/prisma";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { issueAlcalenBearerToken } from "../../apps/api/v2/src/modules/alcalen/alcalen-auth";
import { runtimeEnv } from "../../apps/api/v2/src/modules/alcalen/alcalen-env";
import {
  registerGlobalAlcalenPrismaClient,
  resetGlobalAlcalenPrismaClientForTests,
} from "../../apps/api/v2/src/modules/alcalen/alcalen-prisma-bootstrap";
import { resetSingleFeatureRouteHandlersForTests } from "../../apps/api/v2/src/modules/alcalen/alcalen-single-feature-runtime";
import { verifyFeatureRoutes } from "./feature-route-contract";

type Spec = Parameters<typeof verifyFeatureRoutes>;
type Route = Spec[1];
type Row = { id: string; version: number; status: string; payloadJson: string; auditChecksum: string };
type Actions = {
  create: (extra?: Record<string, unknown>) => Promise<Row>;
  read: (id: string) => Promise<Row>;
  patch: (row: Row, edit: Record<string, unknown>, expected?: number) => Promise<Row>;
  send: (endpoint: Route, method: keyof Route[1], body?: unknown, query?: string) => Promise<Response>;
  tenantId: string;
  secret: string;
};
type Cases = Record<string, (actions: Actions) => Promise<void>>;
function runDurabilityChecks(
  featureId: string,
  first: Route,
  alias: Route,
  example: Spec[3],
  options?: Spec[4],
  cases: Cases = {}
) {
  verifyFeatureRoutes(featureId, first, alias, example, options);
  describe(featureId + " transactional guarantees", () => {
    const secret = randomBytes(32).toString("hex");
    let tenantId: string;
    let key: string;
    beforeEach(() => {
      if (!runtimeEnv.DATABASE_URL || runtimeEnv.DATABASE_URL !== runtimeEnv.ALCALEN_TEST_DATABASE_URL)
        throw Error("Select a disposable test database");
      resetSingleFeatureRouteHandlersForTests();
      vi.stubEnv("ALCALEN_SIGNING_SECRET", secret);
      tenantId = "durable-" + randomUUID();
      key = randomUUID();
      options?.configure?.(tenantId, "foreign-" + randomUUID(), example);
    });
    afterEach(async () => {
      resetGlobalAlcalenPrismaClientForTests();
      resetSingleFeatureRouteHandlersForTests();
      vi.unstubAllEnvs();
      await prisma.$disconnect();
    });
    async function send([path, route]: Route, method: keyof Route[1], body?: unknown, query = "") {
      const authorization =
        "Bearer " + issueAlcalenBearerToken({ sub: "test-operator", tenantId, roles: ["admin"] }, secret);
      const request = new Request("https://calendar.example.invalid/api/v2/alcalen/" + path + query, {
        method,
        headers: { authorization, "content-type": "application/json", "idempotency-key": key },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      return route[method](request);
    }
    async function create(extra?: Record<string, unknown>): Promise<Row> {
      const res = await send(first, "POST", { ...example, ...extra });
      expect(res.status).toBe(201);
      return (await res.json()).data;
    }
    async function read(id: string): Promise<Row> {
      const res = await send(alias, "GET", undefined, "?id=" + encodeURIComponent(id));
      expect(res.status).toBe(200);
      return (await res.json()).data;
    }
    async function patch(row: Row, edit: Record<string, unknown>, expected = 200) {
      const res = await send(first, "PATCH", { id: row.id, expectedVersion: row.version, ...edit });
      expect(res.status).toBe(expected);
      const stored = await read(row.id);
      expect(stored.version).toBe(row.version + Number(expected === 200));
      if (expected !== 200) expect(stored.auditChecksum).toBe(row.auditChecksum);
      return stored;
    }
    const usage = () => prisma.alcalenUsageLedger.count({ where: { tenantId } });
    const receipts = () => prisma.alcalenCreateReceipt.count({ where: { tenantId } });
    it("rolls back the record, receipt and charge when metering fails and permits the same key to retry", async () => {
      await withMeteringFailure(() => send(alias, "POST", example));
      expect(await receipts()).toBe(0);
      expect(await usage()).toBe(0);
      const list = await send(first, "GET");
      expect(list.status).toBe(200);
      expect((await list.json()).data).toEqual([]);
      const saved = await create();
      expect((await read(saved.id)).auditChecksum).toBe(saved.auditChecksum);
      expect(await receipts()).toBe(1);
      expect(await usage()).toBe(1);
    });
    it("preserves version, payload and charge count on failed edit and deletion", async () => {
      const saved = await create();
      await withMeteringFailure(() =>
        send(alias, "PATCH", { id: saved.id, expectedVersion: saved.version, status: saved.status })
      );
      expect(await read(saved.id)).toEqual(saved);
      await withMeteringFailure(() =>
        send(
          first,
          "DELETE",
          undefined,
          "?id=" + encodeURIComponent(saved.id) + "&expectedVersion=" + saved.version
        )
      );
      expect(await read(saved.id)).toEqual(saved);
      expect(await usage()).toBe(1);
      expect(await receipts()).toBe(1);
    });
    for (const [name, check] of Object.entries(cases)) {
      it(name, () => check({ create, patch, read, send, tenantId, secret }));
    }
  });
}

async function withMeteringFailure(operation: () => Promise<Response>) {
  let writes = 0;
  const client = prisma.$extends({
    query: {
      alcalenUsageLedger: {
        async create({ args, query }) {
          await query(args);
          writes++;
          throw new Error("Injected failure after usage insert");
        },
      },
    },
  });
  // Prisma extensions omit client-management methods. All SQL still runs on the real transaction.
  registerGlobalAlcalenPrismaClient(client as unknown as typeof prisma);
  try {
    const res = await operation();
    expect(writes).toBe(1);
    expect(res.status).toBe(503);
    expect(await res.text()).not.toContain("Injected failure");
  } finally {
    resetGlobalAlcalenPrismaClientForTests();
  }
}
export { runDurabilityChecks };
