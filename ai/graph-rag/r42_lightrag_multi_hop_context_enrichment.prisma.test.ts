import { describe, expect, it } from "vitest";
import { issueAlcalenBearerToken } from "../../apps/api/v2/src/modules/alcalen/alcalen-auth";
import { createDbAlcalenAuthResolver } from "../../apps/api/v2/src/modules/alcalen/alcalen-db-auth";
import type {
  AlcalenStateRow,
  AlcalenUsageLedgerRow,
} from "../../apps/api/v2/src/modules/alcalen/alcalen-prisma-types";
import {
  createR42LightragPrismaRouteHandlers,
  type R42LightragPrismaDeps,
  traverseBoundedHops,
} from "./r42_lightrag_prisma_repository";

const SECRET = "alcalen-f28-lightrag-multi-hop-graph-secret-2026-prod";

function createLightragHarness() {
  const rows: AlcalenStateRow[] = [];
  const ledger: AlcalenUsageLedgerRow[] = [];
  const delegate = {
    async create({ data }: { data: Omit<AlcalenStateRow, "deletedAt" | "createdAt" | "updatedAt"> }) {
      const row: AlcalenStateRow = {
        ...data,
        deletedAt: null,
        createdAt: new Date(),
        updatedAt: new Date(),
      };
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
      for (let i = rows.length - 1; i >= 0; i -= 1) {
        if (rows[i].tenantId === where.tenantId && (where.id === undefined || rows[i].id === where.id)) {
          rows.splice(i, 1);
        }
      }
      return { count: before - rows.length };
    },
  };
  const ledgerDelegate = {
    async create({ data }: { data: Omit<AlcalenUsageLedgerRow, "createdAt"> }) {
      const row: AlcalenUsageLedgerRow = { ...data, createdAt: new Date() };
      ledger.push(row);
      return row;
    },
    async findMany({ where }: { where: { tenantId: string; featureId?: string } }) {
      return ledger.filter(
        (l) =>
          l.tenantId === where.tenantId && (where.featureId === undefined || l.featureId === where.featureId)
      );
    },
  };
  const authPrisma = {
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
  const deps: R42LightragPrismaDeps = {
    prisma: {
      alcalenGraphSyncEntityF28: delegate,
      alcalenUsageLedger: ledgerDelegate,
    },
    resolveAuth: createDbAlcalenAuthResolver({ prisma: authPrisma, signingSecret: SECRET }),
    signingSecret: SECRET,
  };
  return { handlers: createR42LightragPrismaRouteHandlers(deps), rows, ledger };
}

describe("R18-F28 R42 LightRAG Multi-Hop Context Enrichment Prisma Route Handlers", () => {
  it("performs bounded 2-hop graph traversal, enforces < 200ms P95 SLA, idempotency, and optimistic locking", async () => {
    const hopResult = traverseBoundedHops(
      "acct:acme",
      [
        { source: "acct:acme", target: "deal:q4", relation: "OWNS", weight: 0.9 },
        { source: "deal:q4", target: "host:priya", relation: "ASSIGNED_TO", weight: 0.85 },
        { source: "host:priya", target: "tz:ist", relation: "IN_REGION", weight: 0.7 },
      ],
      2
    );
    expect(hopResult.reachedEntities).toEqual(["acct:acme", "deal:q4", "host:priya"]);
    expect(hopResult.aggregateWeight).toBe(1.75);

    const { handlers, ledger } = createLightragHarness();
    const token = issueAlcalenBearerToken(
      { sub: "user-28", tenantId: "tenant-rag-28", roles: ["admin"] },
      SECRET
    );
    const headers = {
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
      "idempotency-key": "lightrag-28-key-1",
    };

    const payload = {
      queryText: "Enterprise renewal stakeholders for Acme Q4",
      seedEntityId: "acct:acme",
      entities: ["acct:acme", "deal:q4", "host:priya"],
      edges: [
        { source: "acct:acme", target: "deal:q4", relation: "OWNS", weight: 0.9 },
        { source: "deal:q4", target: "host:priya", relation: "ASSIGNED_TO", weight: 0.85 },
      ],
      maxHops: 2,
      queryLatencyMs: 92,
    };

    const res1 = await handlers.POST(
      new Request("https://alcalen.test/api/v2/alcalen/lightrag-graph", {
        method: "POST",
        headers,
        body: JSON.stringify(payload),
      })
    );
    expect(res1.status).toBe(201);
    expect(res1.headers.get("cache-control")).toBe("no-store");
    const body1 = (await res1.json()) as {
      data: { id: string; payloadJson: string };
    };
    const parsed1 = JSON.parse(body1.data.payloadJson) as {
      slaCompliant: boolean;
      reachedEntityCount: number;
      subgraphDigest: string;
    };
    expect(parsed1.slaCompliant).toBe(true);
    expect(parsed1.reachedEntityCount).toBe(3);
    expect(parsed1.subgraphDigest).toHaveLength(64);
    expect(ledger.length).toBeGreaterThan(0);

    const replay = await handlers.POST(
      new Request("https://alcalen.test/api/v2/alcalen/lightrag-graph", {
        method: "POST",
        headers,
        body: JSON.stringify(payload),
      })
    );
    expect(replay.status).toBe(200);

    const patchOk = await handlers.PATCH(
      new Request("https://alcalen.test/api/v2/alcalen/lightrag-graph", {
        method: "PATCH",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify({ id: body1.data.id, expectedVersion: 1, status: "INDEXED" }),
      })
    );
    expect(patchOk.status).toBe(200);

    const patchConflict = await handlers.PATCH(
      new Request("https://alcalen.test/api/v2/alcalen/lightrag-graph", {
        method: "PATCH",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify({ id: body1.data.id, expectedVersion: 1, status: "STALE" }),
      })
    );
    expect(patchConflict.status).toBe(409);

    const delRes = await handlers.DELETE(
      new Request(`https://alcalen.test/api/v2/alcalen/lightrag-graph?id=${body1.data.id}`, {
        method: "DELETE",
        headers: { authorization: `Bearer ${token}` },
      })
    );
    expect(delRes.status).toBe(200);
  });

  it("rejects unauthenticated (401), cross-tenant IDOR (403), and DAG cycle (400)", async () => {
    const { handlers } = createLightragHarness();
    const unauth = await handlers.GET(
      new Request("https://alcalen.test/api/v2/alcalen/lightrag-graph", { method: "GET" })
    );
    expect(unauth.status).toBe(401);

    const token = issueAlcalenBearerToken(
      { sub: "user-28", tenantId: "tenant-rag-28", roles: ["admin"] },
      SECRET
    );
    const idor = await handlers.GET(
      new Request("https://alcalen.test/api/v2/alcalen/lightrag-graph?tenantId=tenant-other", {
        method: "GET",
        headers: { authorization: `Bearer ${token}` },
      })
    );
    expect(idor.status).toBe(403);

    const cycleRes = await handlers.POST(
      new Request("https://alcalen.test/api/v2/alcalen/lightrag-graph", {
        method: "POST",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify({
          queryText: "Cyclic DAG test",
          seedEntityId: "n1",
          entities: ["n1", "n2"],
          edges: [{ source: "n1", target: "n2", relation: "LINKS", weight: 0.5 }],
          dagNodes: ["n1", "n2"],
          dagEdges: [
            { from: "n1", to: "n2" },
            { from: "n2", to: "n1" },
          ],
        }),
      })
    );
    expect(cycleRes.status).toBe(400);
  });
});
