import { describe, expect, it } from "vitest";
import { issueAlcalenBearerToken } from "../../apps/api/v2/src/modules/alcalen/alcalen-auth";
import { createDbAlcalenAuthResolver } from "../../apps/api/v2/src/modules/alcalen/alcalen-db-auth";
import type {
  AlcalenStateRow,
  AlcalenUsageLedgerRow,
} from "../../apps/api/v2/src/modules/alcalen/alcalen-prisma-types";
import {
  createR37EmbeddedAnalyticsPrismaRouteHandlers,
  type R37EmbeddedAnalyticsPrismaDeps,
} from "./r37_embedded_analytics_prisma_repository";

const SECRET = "alcalen-f23-embedded-analytics-bi-secret-2026-prod";

function createAnalyticsHarness() {
  const rows: AlcalenStateRow[] = [];
  const ledger: AlcalenUsageLedgerRow[] = [];
  const delegate = {
    async create({ data }: { data: Omit<AlcalenStateRow, "deletedAt" | "createdAt" | "updatedAt"> }) {
      const row: AlcalenStateRow = { ...data, deletedAt: null, createdAt: new Date(), updatedAt: new Date() };
      rows.push(row);
      return row;
    },
    async upsert({
      where,
      create,
      update,
    }: {
      where: { tenantId_idempotencyKey: { tenantId: string; idempotencyKey: string } };
      create: Omit<AlcalenStateRow, "deletedAt" | "createdAt" | "updatedAt">;
      update: Partial<AlcalenStateRow>;
    }) {
      const idx = rows.findIndex(
        (r) =>
          r.tenantId === where.tenantId_idempotencyKey.tenantId &&
          r.idempotencyKey === where.tenantId_idempotencyKey.idempotencyKey
      );
      if (idx >= 0) {
        const cur = rows[idx];
        rows[idx] = {
          ...cur,
          status: update.status ?? cur.status,
          version: update.version ?? cur.version,
          payloadJson: update.payloadJson ?? cur.payloadJson,
          auditChecksum: update.auditChecksum ?? cur.auditChecksum,
          deletedAt: update.deletedAt !== undefined ? update.deletedAt : cur.deletedAt,
          updatedAt: new Date(),
        };
        return rows[idx];
      }
      const row: AlcalenStateRow = {
        ...create,
        deletedAt: null,
        createdAt: new Date(),
        updatedAt: new Date(),
      };
      rows.push(row);
      return row;
    },
    async findFirst({
      where,
    }: {
      where: { id?: string; tenantId: string; idempotencyKey?: string; deletedAt?: null };
    }) {
      return (
        rows.find(
          (r) =>
            r.tenantId === where.tenantId &&
            (where.id === undefined || r.id === where.id) &&
            (where.idempotencyKey === undefined || r.idempotencyKey === where.idempotencyKey) &&
            (where.deletedAt !== null || r.deletedAt === null)
        ) ?? null
      );
    },
    async findUnique({
      where,
    }: {
      where: { id: string } | { tenantId_idempotencyKey: { tenantId: string; idempotencyKey: string } };
    }) {
      if ("id" in where) {
        return rows.find((r) => r.id === where.id) ?? null;
      }
      return (
        rows.find(
          (r) =>
            r.tenantId === where.tenantId_idempotencyKey.tenantId &&
            r.idempotencyKey === where.tenantId_idempotencyKey.idempotencyKey
        ) ?? null
      );
    },
    async findMany({ where }: { where: { tenantId: string; status?: string; deletedAt?: null } }) {
      return rows.filter(
        (r) =>
          r.tenantId === where.tenantId &&
          (where.status === undefined || r.status === where.status) &&
          (where.deletedAt !== null || r.deletedAt === null)
      );
    },
    async updateMany({
      where,
      data,
    }: {
      where: { id: string; tenantId: string; version?: number; deletedAt?: null };
      data: Partial<AlcalenStateRow>;
    }) {
      let count = 0;
      for (const r of rows) {
        if (
          r.id === where.id &&
          r.tenantId === where.tenantId &&
          (where.version === undefined || r.version === where.version) &&
          (where.deletedAt !== null || r.deletedAt === null)
        ) {
          Object.assign(r, data, { updatedAt: new Date() });
          count += 1;
        }
      }
      return { count };
    },
    async deleteMany({ where }: { where: { id?: string; tenantId: string } }) {
      const before = rows.length;
      const keep = rows.filter(
        (r) => !(r.tenantId === where.tenantId && (where.id === undefined || r.id === where.id))
      );
      rows.length = 0;
      rows.push(...keep);
      return { count: before - keep.length };
    },
  };

  const prisma = {
    alcalenReportScheduleF23: delegate,
    alcalenUsageLedger: {
      async create({ data }: { data: Omit<AlcalenUsageLedgerRow, "createdAt"> }) {
        const entry: AlcalenUsageLedgerRow = { ...data, createdAt: new Date() };
        ledger.push(entry);
        return entry;
      },
      async findMany({ where }: { where: { tenantId: string } }) {
        return ledger.filter((e) => e.tenantId === where.tenantId);
      },
    },
    apiKey: {
      async findUnique() {
        return null;
      },
    },
    session: {
      async findUnique() {
        return null;
      },
    },
    membership: {
      async findFirst() {
        return null;
      },
    },
  };

  const deps: R37EmbeddedAnalyticsPrismaDeps = {
    prisma,
    resolveAuth: createDbAlcalenAuthResolver({ prisma, signingSecret: SECRET }),
    signingSecret: SECRET,
  };
  return { handlers: createR37EmbeddedAnalyticsPrismaRouteHandlers(deps), ledger };
}

function bearer(tenantId: string, roles: ("admin" | "operator" | "auditor")[]) {
  const nowSec = Math.floor(Date.now() / 1000);
  return {
    authorization: `Bearer ${issueAlcalenBearerToken({ sub: "usr-f23", tenantId, roles, iat: nowSec, exp: nowSec + 3600 }, SECRET)}`,
  };
}

describe("R18-F23 R37 Embedded Analytics & Executive Dashboards Prisma Route Suite", () => {
  it("mints short-lived signed embed JWT with tenant RLS digest, enforces 409 lock, and preserves usage ledger", async () => {
    const { handlers, ledger } = createAnalyticsHarness();
    const res = await handlers.POST(
      new Request("https://app.alcalen.test/api/v2/alcalen/embedded-analytics", {
        method: "POST",
        headers: {
          ...bearer("tenant-bi", ["operator"]),
          "content-type": "application/json",
          "idempotency-key": "f23-idem-1",
        },
        body: JSON.stringify({
          dashboardId: "exec-bookings-funnel-v1",
          embedTtlSeconds: 300,
          rlsFilters: { region: "us-east", team: "enterprise" },
          renderLatencyMs: 140,
        }),
      })
    );
    expect(res.status).toBe(201);
    const created = (await res.json()) as { data: { id: string; payloadJson: string } };
    const payload = JSON.parse(created.data.payloadJson) as {
      embedJwt?: string;
      embedTokenFingerprint: string;
      slaCompliant: boolean;
      embedTokenIssued: boolean;
    };
    expect(payload.embedTokenIssued).toBe(true);
    expect(payload.embedJwt).toBeUndefined();
    expect(payload.embedTokenFingerprint).toMatch(/^[a-f0-9]{64}$/);
    expect(payload.slaCompliant).toBe(true);

    const conflict = await handlers.PATCH(
      new Request("https://app.alcalen.test/api/v2/alcalen/embedded-analytics", {
        method: "PATCH",
        headers: { ...bearer("tenant-bi", ["operator"]), "content-type": "application/json" },
        body: JSON.stringify({ id: created.data.id, expectedVersion: 99, status: "PAUSED" }),
      })
    );
    expect(conflict.status).toBe(409);

    const del = await handlers.DELETE(
      new Request(`https://app.alcalen.test/api/v2/alcalen/embedded-analytics?id=${created.data.id}`, {
        method: "DELETE",
        headers: bearer("tenant-bi", ["admin"]),
      })
    );
    expect(del.status).toBe(200);
    expect(ledger.length).toBeGreaterThanOrEqual(1);
  });

  it("blocks unauthenticated callers (401) and cyclic query DAGs (400)", async () => {
    const { handlers } = createAnalyticsHarness();
    const unauth = await handlers.GET(
      new Request("https://app.alcalen.test/api/v2/alcalen/embedded-analytics")
    );
    expect(unauth.status).toBe(401);

    const cyc = await handlers.POST(
      new Request("https://app.alcalen.test/api/v2/alcalen/embedded-analytics", {
        method: "POST",
        headers: { ...bearer("tenant-bi", ["operator"]), "content-type": "application/json" },
        body: JSON.stringify({
          dashboardId: "cycle-dash",
          queryNodes: ["q1", "q2"],
          queryEdges: [
            { from: "q1", to: "q2" },
            { from: "q2", to: "q1" },
          ],
        }),
      })
    );
    expect(cyc.status).toBe(400);
  });
});
