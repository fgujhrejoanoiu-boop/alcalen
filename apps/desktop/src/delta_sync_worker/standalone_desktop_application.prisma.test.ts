import { describe, expect, it } from "vitest";
import { issueAlcalenBearerToken } from "../../../api/v2/src/modules/alcalen/alcalen-auth";
import { createDbAlcalenAuthResolver } from "../../../api/v2/src/modules/alcalen/alcalen-db-auth";
import type {
  AlcalenStateRow,
  AlcalenUsageLedgerRow,
} from "../../../api/v2/src/modules/alcalen/alcalen-prisma-types";
import {
  createDesktopSyncPrismaRouteHandlers,
  type DesktopSyncPrismaDeps,
  reconcileDesktopDeltaOps,
} from "./desktop_sync_prisma_repository";

const SECRET = "alcalen-f39-desktop-sync-signing-secret-2026-prod";
const BASE_URL = "https://app.alcalen.test/api/v2/alcalen/standalone-desktop-application";

function createDesktopSyncHarness() {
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
    alcalenDesktopSyncStateF39: delegate,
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

  const deps: DesktopSyncPrismaDeps = {
    prisma,
    resolveAuth: createDbAlcalenAuthResolver({ prisma, signingSecret: SECRET }),
    signingSecret: SECRET,
  };
  return { handlers: createDesktopSyncPrismaRouteHandlers(deps), ledger };
}

function bearer(tenantId: string, roles: ("admin" | "operator" | "auditor")[]) {
  const nowSec = Math.floor(Date.now() / 1000);
  const token = issueAlcalenBearerToken(
    { sub: `usr-f39-${tenantId}`, tenantId, roles, iat: nowSec, exp: nowSec + 3600 },
    SECRET
  );
  return { authorization: `Bearer ${token}` };
}

describe("R18-F39 Standalone Desktop Application Prisma Route Suite", () => {
  it("reconciles SQLCipher delta ops deterministically with stale skip and seq ordering", () => {
    const result = reconcileDesktopDeltaOps(10, [
      { opId: "op-12", seq: 12, kind: "booking_upsert" },
      { opId: "op-09", seq: 9, kind: "availability_update" },
      { opId: "op-11", seq: 11, kind: "availability_update" },
      { opId: "op-10", seq: 10, kind: "booking_upsert" },
    ]);

    expect(result.previousSeq).toBe(10);
    expect(result.nextSeq).toBe(12);
    expect(result.staleSkippedCount).toBe(2);
    expect(result.staleOpIds).toEqual(["op-09", "op-10"]);
    expect(result.acceptedCount).toBe(2);
    expect(result.acceptedOpIds).toEqual(["op-11", "op-12"]);
    expect(result.effectiveOps).toEqual([
      { opId: "op-11", seq: 11, kind: "availability_update" },
      { opId: "op-12", seq: 12, kind: "booking_upsert" },
    ]);
  });

  it("runs POST/idempotency/GET/PATCH/DELETE lifecycle with SHA-256 digest, launch/RAM SLA, 409 lock, and ledger", async () => {
    const { handlers, ledger } = createDesktopSyncHarness();

    const createRes = await handlers.POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: {
          ...bearer("tenant-desktop-1", ["operator"]),
          "content-type": "application/json",
          "idempotency-key": "f39-idem-desktop-1",
        },
        body: JSON.stringify({
          deviceId: "macbook-pro-m4-01",
          platformOs: "macos",
          airGappedMode: false,
          keychainProvider: "apple_keychain",
          lastSeq: 100,
          pendingOps: [
            { opId: "dop-100", seq: 100, kind: "booking_upsert" },
            { opId: "dop-101", seq: 101, kind: "availability_update" },
            { opId: "dop-102", seq: 102, kind: "booking_upsert" },
          ],
          coldLaunchMs: 640,
          idleRamMb: 118,
          syncNodes: ["sqlcipher", "delta_merge", "ack"],
          syncEdges: [
            { from: "sqlcipher", to: "delta_merge" },
            { from: "delta_merge", to: "ack" },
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
      platformOs: string;
      keychainProvider: string;
      sqlcipherDeltaDigest: string;
      slaMaxColdLaunchMs: number;
      slaMaxIdleRamMb: number;
      slaCompliant: boolean;
      reconciliation: {
        nextSeq: number;
        staleSkippedCount: number;
        acceptedCount: number;
      };
    };
    expect(payload.contractVersion).toBe("contracts.desktop.shell.v1");
    expect(payload.platformOs).toBe("macos");
    expect(payload.keychainProvider).toBe("apple_keychain");
    expect(payload.sqlcipherDeltaDigest).toMatch(/^[a-f0-9]{64}$/);
    expect(payload.slaMaxColdLaunchMs).toBe(1500);
    expect(payload.slaMaxIdleRamMb).toBe(180);
    expect(payload.slaCompliant).toBe(true);
    expect(payload.reconciliation.nextSeq).toBe(102);
    expect(payload.reconciliation.staleSkippedCount).toBe(1);
    expect(payload.reconciliation.acceptedCount).toBe(2);

    const replayRes = await handlers.POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: {
          ...bearer("tenant-desktop-1", ["operator"]),
          "content-type": "application/json",
          "idempotency-key": "f39-idem-desktop-1",
        },
        body: JSON.stringify({
          deviceId: "macbook-pro-m4-01",
          platformOs: "macos",
          keychainProvider: "apple_keychain",
          lastSeq: 100,
        }),
      })
    );
    expect(replayRes.status).toBe(200);
    const replayed = (await replayRes.json()) as { data: { id: string } };
    expect(replayed.data.id).toBe(created.data.id);

    const slowRes = await handlers.POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: {
          ...bearer("tenant-desktop-1", ["operator"]),
          "content-type": "application/json",
          "idempotency-key": "f39-idem-desktop-slow",
        },
        body: JSON.stringify({
          deviceId: "win-workstation-09",
          platformOs: "windows",
          airGappedMode: true,
          keychainProvider: "windows_credential_manager",
          lastSeq: 5,
          coldLaunchMs: 1620,
          idleRamMb: 192,
        }),
      })
    );
    expect(slowRes.status).toBe(201);
    const slowJson = (await slowRes.json()) as { data: { payloadJson: string } };
    const slowPayload = JSON.parse(slowJson.data.payloadJson) as {
      slaCompliant: boolean;
      airGappedMode: boolean;
    };
    expect(slowPayload.slaCompliant).toBe(false);
    expect(slowPayload.airGappedMode).toBe(true);

    const listRes = await handlers.GET(
      new Request(BASE_URL, { headers: bearer("tenant-desktop-1", ["auditor"]) })
    );
    expect(listRes.status).toBe(200);
    const listed = (await listRes.json()) as { data: { id: string }[] };
    expect(listed.data.length).toBe(2);

    const conflictRes = await handlers.PATCH(
      new Request(BASE_URL, {
        method: "PATCH",
        headers: { ...bearer("tenant-desktop-1", ["operator"]), "content-type": "application/json" },
        body: JSON.stringify({ id: created.data.id, expectedVersion: 99, status: "SYNCED" }),
      })
    );
    expect(conflictRes.status).toBe(409);

    const patchRes = await handlers.PATCH(
      new Request(BASE_URL, {
        method: "PATCH",
        headers: { ...bearer("tenant-desktop-1", ["operator"]), "content-type": "application/json" },
        body: JSON.stringify({
          id: created.data.id,
          expectedVersion: created.data.version,
          status: "SYNCED",
          coldLaunchMs: 590,
          idleRamMb: 112,
        }),
      })
    );
    expect(patchRes.status).toBe(200);

    const delRes = await handlers.DELETE(
      new Request(`${BASE_URL}?id=${created.data.id}`, {
        method: "DELETE",
        headers: bearer("tenant-desktop-1", ["admin"]),
      })
    );
    expect(delRes.status).toBe(200);
    expect(ledger.length).toBeGreaterThanOrEqual(1);
  });

  it("enforces fail-closed 401/403, cross-tenant IDOR isolation, and 400 DAG cycle rejection", async () => {
    const { handlers } = createDesktopSyncHarness();

    const unauth = await handlers.GET(new Request(BASE_URL));
    expect(unauth.status).toBe(401);

    const forbiddenPost = await handlers.POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: { ...bearer("tenant-a", ["auditor"]), "content-type": "application/json" },
        body: JSON.stringify({
          deviceId: "linux-box-1",
          platformOs: "linux",
          keychainProvider: "libsecret",
          lastSeq: 1,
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
          "idempotency-key": "f39-tenant-a-desktop",
        },
        body: JSON.stringify({
          deviceId: "linux-box-1",
          platformOs: "linux",
          keychainProvider: "libsecret",
          lastSeq: 7,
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
          status: "AIR_GAPPED",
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
          deviceId: "linux-cycle-1",
          platformOs: "linux",
          keychainProvider: "libsecret",
          lastSeq: 2,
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
