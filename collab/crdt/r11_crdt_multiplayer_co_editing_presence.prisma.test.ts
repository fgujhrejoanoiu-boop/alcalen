import { describe, expect, it } from "vitest";
import { issueAlcalenBearerToken } from "../../apps/api/v2/src/modules/alcalen/alcalen-auth";
import { createDbAlcalenAuthResolver } from "../../apps/api/v2/src/modules/alcalen/alcalen-db-auth";
import type {
  AlcalenStateRow,
  AlcalenUsageLedgerRow,
} from "../../apps/api/v2/src/modules/alcalen/alcalen-prisma-types";
import {
  createR11CrdtCollabPrismaRouteHandlers,
  type R11CrdtCollabPrismaDeps,
} from "./r11_crdt_collab_prisma_repository";

const SECRET = "alcalen-f22-crdt-multiplayer-collab-secret-2026-prod";

function createCrdtHarness() {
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
    alcalenCollabCrdtSnapshotF22: delegate,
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

  const deps: R11CrdtCollabPrismaDeps = {
    prisma,
    resolveAuth: createDbAlcalenAuthResolver({ prisma, signingSecret: SECRET }),
    signingSecret: SECRET,
  };
  return { handlers: createR11CrdtCollabPrismaRouteHandlers(deps), ledger };
}

function bearer(tenantId: string, roles: ("admin" | "operator" | "auditor")[]) {
  const nowSec = Math.floor(Date.now() / 1000);
  return {
    authorization: `Bearer ${issueAlcalenBearerToken({ sub: "usr-f22", tenantId, roles, iat: nowSec, exp: nowSec + 3600 }, SECRET)}`,
  };
}

describe("R18-F22 R11 CRDT Multiplayer Co-Editing & Presence Prisma Route Suite", () => {
  it("merges Yjs state vectors deterministically, enforces 409 optimistic lock, and preserves usage ledger", async () => {
    const { handlers, ledger } = createCrdtHarness();
    const res = await handlers.POST(
      new Request("https://app.alcalen.test/api/v2/alcalen/crdt-collab", {
        method: "POST",
        headers: {
          ...bearer("tenant-crdt", ["operator"]),
          "content-type": "application/json",
          "idempotency-key": "f22-idem-1",
        },
        body: JSON.stringify({
          roomId: "schedule-grid-q4",
          localStateVector: { "client-1": 5, "client-2": 2 },
          remoteStateVector: { "client-1": 3, "client-2": 7, "client-3": 4 },
          activeEditors: ["alice", "bob", "carol"],
          propagationLatencyMs: 22,
        }),
      })
    );
    expect(res.status).toBe(201);
    const created = (await res.json()) as { data: { id: string; payloadJson: string } };
    const payload = JSON.parse(created.data.payloadJson) as {
      mergedStateVector: Record<string, number>;
      deltaOperations: number;
      slaCompliant: boolean;
    };
    expect(payload.mergedStateVector).toEqual({ "client-1": 5, "client-2": 7, "client-3": 4 });
    expect(payload.deltaOperations).toBe(11);
    expect(payload.slaCompliant).toBe(true);

    const conflict = await handlers.PATCH(
      new Request("https://app.alcalen.test/api/v2/alcalen/crdt-collab", {
        method: "PATCH",
        headers: { ...bearer("tenant-crdt", ["operator"]), "content-type": "application/json" },
        body: JSON.stringify({ id: created.data.id, expectedVersion: 99, status: "COMPACTING" }),
      })
    );
    expect(conflict.status).toBe(409);

    const del = await handlers.DELETE(
      new Request(`https://app.alcalen.test/api/v2/alcalen/crdt-collab?id=${created.data.id}`, {
        method: "DELETE",
        headers: bearer("tenant-crdt", ["admin"]),
      })
    );
    expect(del.status).toBe(200);
    expect(ledger.length).toBeGreaterThanOrEqual(1);
  });

  it("blocks unauthenticated callers (401) and cyclic sync DAGs (400)", async () => {
    const { handlers } = createCrdtHarness();
    const unauth = await handlers.GET(new Request("https://app.alcalen.test/api/v2/alcalen/crdt-collab"));
    expect(unauth.status).toBe(401);

    const cyc = await handlers.POST(
      new Request("https://app.alcalen.test/api/v2/alcalen/crdt-collab", {
        method: "POST",
        headers: { ...bearer("tenant-crdt", ["operator"]), "content-type": "application/json" },
        body: JSON.stringify({
          roomId: "cycle-room",
          localStateVector: { a: 1 },
          remoteStateVector: { b: 1 },
          activeEditors: ["alice"],
          syncNodes: ["ws", "store"],
          syncEdges: [
            { from: "ws", to: "store" },
            { from: "store", to: "ws" },
          ],
        }),
      })
    );
    expect(cyc.status).toBe(400);
  });
});
