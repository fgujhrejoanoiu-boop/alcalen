import { describe, expect, it } from "vitest";
import { issueAlcalenBearerToken } from "../../apps/api/v2/src/modules/alcalen/alcalen-auth";
import { createDbAlcalenAuthResolver } from "../../apps/api/v2/src/modules/alcalen/alcalen-db-auth";
import type {
  AlcalenStateRow,
  AlcalenUsageLedgerRow,
} from "../../apps/api/v2/src/modules/alcalen/alcalen-prisma-types";
import {
  createR24HybridSearchPrismaRouteHandlers,
  type R24HybridSearchPrismaDeps,
} from "./r24_hybrid_search_prisma_repository";

const SECRET = "alcalen-f14-hybrid-search-signing-secret-2026-prod";

function createHybridSearchHarness() {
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
    alcalenSearchSyncCheckpointF14: delegate,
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

  const deps: R24HybridSearchPrismaDeps = {
    prisma,
    resolveAuth: createDbAlcalenAuthResolver({ prisma, signingSecret: SECRET }),
    signingSecret: SECRET,
  };
  return { handlers: createR24HybridSearchPrismaRouteHandlers(deps), ledger };
}

function bearer(tenantId: string, roles: ("admin" | "operator" | "auditor")[]) {
  const nowSec = Math.floor(Date.now() / 1000);
  return {
    authorization: `Bearer ${issueAlcalenBearerToken({ sub: "usr-f14", tenantId, roles, iat: nowSec, exp: nowSec + 3600 }, SECRET)}`,
  };
}

describe("R18-F14 R24 Hybrid Lexical-Vector Search Prisma Route Suite", () => {
  it("computes BM25 + ANN RRF ranking, strips cross-tenant docs, and enforces CRUD + 409 + immutable ledger", async () => {
    const { handlers, ledger } = createHybridSearchHarness();
    const res = await handlers.POST(
      new Request("https://app.alcalen.test/api/v2/alcalen/hybrid-search", {
        method: "POST",
        headers: {
          ...bearer("tenant-s1", ["operator"]),
          "content-type": "application/json",
          "idempotency-key": "f14-idem-1",
        },
        body: JSON.stringify({
          indexName: "bookings_v2",
          queryText: "cardiology follow up",
          candidates: [
            { docId: "doc-a", bm25Score: 12.4, vectorScore: 0.91, tenantTag: "tenant-s1" },
            { docId: "doc-b", bm25Score: 4.1, vectorScore: 0.72, tenantTag: "tenant-s1" },
            { docId: "doc-evil", bm25Score: 99.0, vectorScore: 0.99, tenantTag: "tenant-other" },
          ],
        }),
      })
    );
    expect(res.status).toBe(201);
    const created = (await res.json()) as { data: { id: string; version: number; payloadJson: string } };
    const payload = JSON.parse(created.data.payloadJson) as {
      rankedHits: { docId: string }[];
      filteredOutCrossTenantCount: number;
    };
    expect(payload.rankedHits[0].docId).toBe("doc-a");
    expect(payload.filteredOutCrossTenantCount).toBe(1);

    const conflict = await handlers.PATCH(
      new Request("https://app.alcalen.test/api/v2/alcalen/hybrid-search", {
        method: "PATCH",
        headers: { ...bearer("tenant-s1", ["operator"]), "content-type": "application/json" },
        body: JSON.stringify({ id: created.data.id, expectedVersion: 99, status: "REINDEXING" }),
      })
    );
    expect(conflict.status).toBe(409);

    const del = await handlers.DELETE(
      new Request(`https://app.alcalen.test/api/v2/alcalen/hybrid-search?id=${created.data.id}`, {
        method: "DELETE",
        headers: bearer("tenant-s1", ["admin"]),
      })
    );
    expect(del.status).toBe(200);
    expect(ledger.length).toBeGreaterThanOrEqual(1);
  });

  it("rejects unauthenticated requests (401) and cyclic search pipeline DAGs (400)", async () => {
    const { handlers } = createHybridSearchHarness();
    const unauth = await handlers.GET(new Request("https://app.alcalen.test/api/v2/alcalen/hybrid-search"));
    expect(unauth.status).toBe(401);

    const cyc = await handlers.POST(
      new Request("https://app.alcalen.test/api/v2/alcalen/hybrid-search", {
        method: "POST",
        headers: { ...bearer("tenant-s1", ["operator"]), "content-type": "application/json" },
        body: JSON.stringify({
          indexName: "bookings_v2",
          queryText: "cycle test",
          candidates: [{ docId: "doc-1", bm25Score: 1, vectorScore: 0.5 }],
          pipelineNodes: ["bm25", "ann"],
          pipelineEdges: [
            { from: "bm25", to: "ann" },
            { from: "ann", to: "bm25" },
          ],
        }),
      })
    );
    expect(cyc.status).toBe(400);
  });
});
