import { randomBytes, randomUUID } from "node:crypto";
import { prisma } from "@calcom/prisma";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { issueAlcalenBearerToken } from "../../apps/api/v2/src/modules/alcalen/alcalen-auth";
import { runtimeEnv } from "../../apps/api/v2/src/modules/alcalen/alcalen-env";
import { resetSingleFeatureRouteHandlersForTests } from "../../apps/api/v2/src/modules/alcalen/alcalen-single-feature-runtime";

type Method = "GET" | "POST" | "PATCH" | "DELETE";
type Endpoint = readonly [string, Record<Method, (req: Request) => Promise<Response>>];

function verifyFeatureRoutes(
  featureId: string,
  first: Endpoint,
  alias: Endpoint,
  example: Record<string, unknown>,
  options?: {
    configure?: (tenant: string, foreign: string, data: Record<string, unknown>) => void;
    invalid?: [Record<string, unknown>, number][];
    excluded?: string[];
  }
) {
  const secret = randomBytes(32).toString("hex");
  const tenantId = `route-${randomUUID()}`;
  const foreign = `other-${randomUUID()}`;
  const key = randomUUID();
  function token(tenant: string, role: "admin" | "member" = "admin") {
    return (
      "Bearer " + issueAlcalenBearerToken({ sub: "test-operator", tenantId: tenant, roles: [role] }, secret)
    );
  }
  const auth = token(tenantId);
  function call(
    [path, route]: Endpoint,
    method: Method,
    payload?: unknown,
    query = "",
    authorization = auth
  ) {
    const headers: Record<string, string> = { "content-type": "application/json", "idempotency-key": key };
    if (authorization) headers.authorization = authorization;
    const req = new Request("https://calendar.example.invalid/api/v2/alcalen/" + path + query, {
      method,
      headers,
      body: payload === undefined ? undefined : JSON.stringify(payload),
    });
    return route[method](req);
  }
  describe(featureId + " PostgreSQL route contract", () => {
    beforeAll(() => {
      if (!runtimeEnv.DATABASE_URL || runtimeEnv.DATABASE_URL !== runtimeEnv.ALCALEN_TEST_DATABASE_URL)
        throw Error("Select the disposable integration database explicitly");
      resetSingleFeatureRouteHandlersForTests();
      vi.stubEnv("ALCALEN_SIGNING_SECRET", secret);
      options?.configure?.(tenantId, foreign, example);
    });
    afterAll(async () => {
      resetSingleFeatureRouteHandlersForTests();
      vi.unstubAllEnvs();
      await prisma.$disconnect();
    });
    for (const endpoint of [first, alias]) {
      it(endpoint[0] + " denies unsigned reads, cross-tenant and member writes", async () => {
        expect((await call(endpoint, "GET", undefined, "", "")).status).toBe(401);
        expect((await call(endpoint, "GET", undefined, "?tenantId=" + foreign)).status).toBe(403);
        expect((await call(endpoint, "POST", { ...example, tenantId: foreign })).status).toBe(403);
        expect((await call(endpoint, "POST", example, "", token(tenantId, "member"))).status).toBe(403);
        expect((await call(endpoint, "POST", { ...example, idempotencyKey: randomUUID() })).status).toBe(400);
        expect((await call(endpoint, "DELETE")).status).toBe(400);
        for (const [patch, status] of options?.invalid ?? []) {
          expect((await call(endpoint, "POST", { ...example, ...patch })).status).toBe(status);
        }
        expect(await prisma.alcalenCreateReceipt.count({ where: { tenantId } })).toBe(0);
        expect(await prisma.alcalenUsageLedger.count({ where: { tenantId } })).toBe(0);
      });
    }
    it("commits one racing create, isolates both aliases and rejects stale edits and deletion", async () => {
      const post = (target: Endpoint) => call(target, "POST", { ...example, idempotencyKey: key });
      const responses = await Promise.all([post(first), post(alias), post(first)]);
      expect(responses.map((x) => x.status).sort()).toEqual([200, 200, 201]);
      const results = await Promise.all(responses.map((x) => x.json()));
      const { id, status, version } = results[0].data;
      expect(new Set(results.map((x) => x.data.id))).toEqual(new Set([id]));
      expect(results.filter((x) => x.deduplicated)).toHaveLength(2);
      const query = "?id=" + encodeURIComponent(id);
      const otherToken = token(foreign);
      const update = { id, status, expectedVersion: version };
      expect((await call(alias, "GET", undefined, query, otherToken)).status).toBe(404);
      expect((await call(first, "PATCH", update, "", otherToken)).status).toBe(404);
      expect(
        (await call(alias, "DELETE", undefined, query + "&expectedVersion=" + version, otherToken)).status
      ).toBe(404);
      const snapshot = await call(alias, "GET", undefined, "?stream=sse");
      expect(snapshot.status).toBe(200);
      const serialized = await snapshot.text();
      expect(serialized).toContain(id);
      for (const excluded of options?.excluded ?? []) {
        expect(serialized).not.toContain(excluded);
        expect(JSON.stringify(results)).not.toContain(excluded);
      }
      const edits = await Promise.all([call(first, "PATCH", update), call(alias, "PATCH", update)]);
      expect(edits.map((x) => x.status).sort()).toEqual([200, 409]);
      const current = await call(first, "GET", undefined, query);
      expect((await current.json()).data.version).toBe(version + 1);
      const remove = (v: number) => call(alias, "DELETE", undefined, query + "&expectedVersion=" + v);
      expect((await remove(version)).status).toBe(409);
      expect((await remove(version + 1)).status).toBe(200);
      expect((await call(first, "GET", undefined, query)).status).toBe(404);
      expect((await post(first)).status).toBe(409);
      const rows = await prisma.alcalenUsageLedger.findMany({
        where: { tenantId },
        select: { featureId: true, operation: true, unitsConsumed: true },
      });
      expect(rows.map((row) => row.featureId)).toEqual([featureId, featureId, featureId]);
      expect(rows.map((row) => row.operation).sort()).toEqual(["CREATE", "DELETE", "UPDATE"]);
      expect(rows.map((row) => row.unitsConsumed).sort()).toEqual([0, 1, 1]);
      expect(await prisma.alcalenUsageLedger.count({ where: { tenantId: foreign } })).toBe(0);
      expect(await prisma.alcalenCreateReceipt.count({ where: { tenantId, idempotencyKey: key } })).toBe(1);
    });
  });
}
export { verifyFeatureRoutes };
