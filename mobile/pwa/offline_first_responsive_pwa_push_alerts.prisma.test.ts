import { describe, expect, it } from "vitest";
import { issueAlcalenBearerToken } from "../../apps/api/v2/src/modules/alcalen/alcalen-auth";
import { createDbAlcalenAuthResolver } from "../../apps/api/v2/src/modules/alcalen/alcalen-db-auth";
import type {
  AlcalenStateRow,
  AlcalenUsageLedgerRow,
} from "../../apps/api/v2/src/modules/alcalen/alcalen-prisma-types";
import {
  createOfflinePwaPrismaRouteHandlers,
  type OfflinePwaPrismaDeps,
  reconcileOfflineMutations,
} from "./offline_pwa_prisma_repository";

const SECRET = "alcalen-f34-offline-pwa-signing-secret-2026-prod";
const BASE_URL = "https://app.alcalen.test/api/v2/alcalen/offline-first-responsive-pwa-push-alerts";

function createOfflinePwaHarness() {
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
      const keep = rows.filter(
        (r) => !(r.tenantId === where.tenantId && (where.id === undefined || r.id === where.id))
      );
      rows.length = 0;
      rows.push(...keep);
      return { count: before - keep.length };
    },
  };

  const prisma = {
    alcalenMobileSyncCursorF34: delegate,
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

  const deps: OfflinePwaPrismaDeps = {
    prisma,
    resolveAuth: createDbAlcalenAuthResolver({ prisma, signingSecret: SECRET }),
    signingSecret: SECRET,
  };
  return { handlers: createOfflinePwaPrismaRouteHandlers(deps), ledger };
}

function bearer(tenantId: string, roles: ("admin" | "operator" | "auditor")[]) {
  const nowSec = Math.floor(Date.now() / 1000);
  const token = issueAlcalenBearerToken(
    { sub: `usr-f34-${tenantId}`, tenantId, roles, iat: nowSec, exp: nowSec + 3600 },
    SECRET
  );
  return { authorization: `Bearer ${token}` };
}

describe("R18-F34 Offline-First Responsive PWA & Push Alerts Prisma Route Suite", () => {
  it("reconciles offline mutation cursors deterministically with stale skip and last-write-wins", () => {
    const result = reconcileOfflineMutations(10, [
      { opId: "op-12", entityId: "doc-1", seq: 12, action: "upsert" },
      { opId: "op-09", entityId: "doc-0", seq: 9, action: "delete" },
      { opId: "op-11", entityId: "doc-1", seq: 11, action: "upsert" },
      { opId: "op-13", entityId: "doc-2", seq: 13, action: "delete" },
    ]);

    expect(result.previousCursorSeq).toBe(10);
    expect(result.nextCursorSeq).toBe(13);
    expect(result.staleSkippedCount).toBe(1);
    expect(result.staleOpIds).toEqual(["op-09"]);
    expect(result.acceptedCount).toBe(3);
    expect(result.conflictCount).toBe(1);
    expect(result.supersededOpIds).toEqual(["op-11"]);
    expect(result.hasConflicts).toBe(true);
    expect(result.effectiveOps).toEqual([
      { opId: "op-12", entityId: "doc-1", seq: 12, action: "upsert" },
      { opId: "op-13", entityId: "doc-2", seq: 13, action: "delete" },
    ]);
  });

  it("runs POST/idempotency/GET/PATCH/DELETE lifecycle with SHA-256 digests, Lighthouse SLA, 409 lock, and ledger", async () => {
    const { handlers, ledger } = createOfflinePwaHarness();

    const createRes = await handlers.POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: {
          ...bearer("tenant-pwa-1", ["operator"]),
          "content-type": "application/json",
          "idempotency-key": "f34-idem-pwa-1",
        },
        body: JSON.stringify({
          deviceId: "dev-iphone-16-pro",
          storageEngine: "opfs",
          lastSyncedSeq: 40,
          pendingMutations: [
            { opId: "m-40", entityId: "note-1", seq: 40, action: "upsert" },
            { opId: "m-41", entityId: "note-2", seq: 41, action: "upsert" },
            { opId: "m-42", entityId: "note-2", seq: 42, action: "delete" },
          ],
          vapidPushEndpoint: "https://push.alcalen.test/v1/subscriptions/abc123",
          lighthousePwaScore: 98,
          syncNodes: ["queue", "reconcile", "ack"],
          syncEdges: [
            { from: "queue", to: "reconcile" },
            { from: "reconcile", to: "ack" },
          ],
        }),
      })
    );
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as {
      data: { id: string; version: number; payloadJson: string };
    };
    const payload = JSON.parse(created.data.payloadJson) as {
      contractVersion: string;
      storageEngine: string;
      cursorDigest: string;
      pushFingerprint: string;
      vapidPushEnabled: boolean;
      slaTargetLighthouseScore: number;
      slaCompliant: boolean;
      reconciliation: {
        nextCursorSeq: number;
        staleSkippedCount: number;
        conflictCount: number;
        hasConflicts: boolean;
      };
    };
    expect(payload.contractVersion).toBe("internal.core.v1");
    expect(payload.storageEngine).toBe("opfs");
    expect(payload.vapidPushEnabled).toBe(true);
    expect(payload.cursorDigest).toMatch(/^[a-f0-9]{64}$/);
    expect(payload.pushFingerprint).toMatch(/^[a-f0-9]{64}$/);
    expect(payload.slaTargetLighthouseScore).toBe(95);
    expect(payload.slaCompliant).toBe(true);
    expect(payload.reconciliation.nextCursorSeq).toBe(42);
    expect(payload.reconciliation.staleSkippedCount).toBe(1);
    expect(payload.reconciliation.conflictCount).toBe(1);
    expect(payload.reconciliation.hasConflicts).toBe(true);

    const replayRes = await handlers.POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: {
          ...bearer("tenant-pwa-1", ["operator"]),
          "content-type": "application/json",
          "idempotency-key": "f34-idem-pwa-1",
        },
        body: JSON.stringify({
          deviceId: "dev-iphone-16-pro",
          storageEngine: "opfs",
          lastSyncedSeq: 40,
        }),
      })
    );
    expect(replayRes.status).toBe(200);
    const replayed = (await replayRes.json()) as { data: { id: string } };
    expect(replayed.data.id).toBe(created.data.id);

    const lowScoreRes = await handlers.POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: {
          ...bearer("tenant-pwa-1", ["operator"]),
          "content-type": "application/json",
          "idempotency-key": "f34-idem-pwa-low",
        },
        body: JSON.stringify({
          deviceId: "dev-legacy-android",
          storageEngine: "indexeddb",
          lastSyncedSeq: 5,
          lighthousePwaScore: 91,
        }),
      })
    );
    expect(lowScoreRes.status).toBe(201);
    const lowScoreJson = (await lowScoreRes.json()) as { data: { payloadJson: string } };
    const lowScorePayload = JSON.parse(lowScoreJson.data.payloadJson) as {
      slaCompliant: boolean;
      vapidPushEnabled: boolean;
    };
    expect(lowScorePayload.slaCompliant).toBe(false);
    expect(lowScorePayload.vapidPushEnabled).toBe(false);

    const listRes = await handlers.GET(
      new Request(BASE_URL, { headers: bearer("tenant-pwa-1", ["auditor"]) })
    );
    expect(listRes.status).toBe(200);
    const listed = (await listRes.json()) as { data: { id: string }[] };
    expect(listed.data.length).toBe(2);

    const conflictRes = await handlers.PATCH(
      new Request(BASE_URL, {
        method: "PATCH",
        headers: { ...bearer("tenant-pwa-1", ["operator"]), "content-type": "application/json" },
        body: JSON.stringify({ id: created.data.id, expectedVersion: 99, status: "SYNCED" }),
      })
    );
    expect(conflictRes.status).toBe(409);

    const patchRes = await handlers.PATCH(
      new Request(BASE_URL, {
        method: "PATCH",
        headers: { ...bearer("tenant-pwa-1", ["operator"]), "content-type": "application/json" },
        body: JSON.stringify({
          id: created.data.id,
          expectedVersion: created.data.version,
          status: "CONFLICT_QUEUED",
          lighthousePwaScore: 99,
        }),
      })
    );
    expect(patchRes.status).toBe(200);

    const delRes = await handlers.DELETE(
      new Request(`${BASE_URL}?id=${created.data.id}`, {
        method: "DELETE",
        headers: bearer("tenant-pwa-1", ["admin"]),
      })
    );
    expect(delRes.status).toBe(200);
    expect(ledger.length).toBeGreaterThanOrEqual(1);
  });

  it("enforces fail-closed 401/403, cross-tenant IDOR isolation, and 400 DAG cycle rejection", async () => {
    const { handlers } = createOfflinePwaHarness();

    const unauth = await handlers.GET(new Request(BASE_URL));
    expect(unauth.status).toBe(401);

    const forbiddenPost = await handlers.POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: { ...bearer("tenant-a", ["auditor"]), "content-type": "application/json" },
        body: JSON.stringify({
          deviceId: "dev-a-1",
          storageEngine: "indexeddb",
          lastSyncedSeq: 1,
        }),
      })
    );
    expect(forbiddenPost.status).toBe(403);

    const createdRes = await handlers.POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: {
          ...bearer("tenant-a", ["operator"]),
          "content-type": "application/json",
          "idempotency-key": "f34-tenant-a-pwa",
        },
        body: JSON.stringify({
          deviceId: "dev-a-1",
          storageEngine: "opfs",
          lastSyncedSeq: 7,
        }),
      })
    );
    expect(createdRes.status).toBe(201);
    const created = (await createdRes.json()) as { data: { id: string; version: number } };

    const crossTenantGet = await handlers.GET(
      new Request(BASE_URL, { headers: bearer("tenant-b", ["admin"]) })
    );
    expect(crossTenantGet.status).toBe(200);
    const crossList = (await crossTenantGet.json()) as { data: { id: string }[] };
    expect(crossList.data).toHaveLength(0);

    const crossTenantPatch = await handlers.PATCH(
      new Request(BASE_URL, {
        method: "PATCH",
        headers: { ...bearer("tenant-b", ["admin"]), "content-type": "application/json" },
        body: JSON.stringify({
          id: created.data.id,
          expectedVersion: created.data.version,
          status: "CONFLICT_QUEUED",
        }),
      })
    );
    expect(crossTenantPatch.status).toBe(404);

    const crossTenantDelete = await handlers.DELETE(
      new Request(`${BASE_URL}?id=${created.data.id}`, {
        method: "DELETE",
        headers: bearer("tenant-b", ["admin"]),
      })
    );
    expect(crossTenantDelete.status).toBe(404);

    const cyclicDag = await handlers.POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: { ...bearer("tenant-a", ["operator"]), "content-type": "application/json" },
        body: JSON.stringify({
          deviceId: "dev-cycle-1",
          storageEngine: "indexeddb",
          lastSyncedSeq: 2,
          syncNodes: ["stage-a", "stage-b"],
          syncEdges: [
            { from: "stage-a", to: "stage-b" },
            { from: "stage-b", to: "stage-a" },
          ],
        }),
      })
    );
    expect(cyclicDag.status).toBe(400);
  });
});
