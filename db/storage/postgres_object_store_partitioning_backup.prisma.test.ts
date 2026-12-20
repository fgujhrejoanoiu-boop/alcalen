import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { issueAlcalenBearerToken } from "../../apps/api/v2/src/modules/alcalen/alcalen-auth";
import { createDbAlcalenAuthResolver } from "../../apps/api/v2/src/modules/alcalen/alcalen-db-auth";
import type {
  AlcalenStateRow,
  AlcalenUsageLedgerRow,
} from "../../apps/api/v2/src/modules/alcalen/alcalen-prisma-types";
import {
  createStoragePartitionPrismaRouteHandlers,
  type StoragePartitionPrismaDeps,
} from "./storage_partition_prisma_repository";

const SECRET = "alcalen-f17-storage-partition-signing-secret-2026-prod";
const BASE_URL = "https://app.alcalen.test/api/v2/alcalen/storage-partitioning";

function createInMemoryStateDelegate(rows: AlcalenStateRow[]) {
  return {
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
}

function createStoragePartitionHarness() {
  const rows: AlcalenStateRow[] = [];
  const ledger: AlcalenUsageLedgerRow[] = [];
  const delegate = createInMemoryStateDelegate(rows);

  const prisma = {
    alcalenStoragePartitionCatalogF17: delegate,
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

  const deps: StoragePartitionPrismaDeps = {
    prisma,
    resolveAuth: createDbAlcalenAuthResolver({ prisma, signingSecret: SECRET }),
    signingSecret: SECRET,
  };
  return { handlers: createStoragePartitionPrismaRouteHandlers(deps), ledger };
}

function bearer(tenantId: string, roles: ("admin" | "operator" | "auditor")[]) {
  const nowSec = Math.floor(Date.now() / 1000);
  return {
    authorization: `Bearer ${issueAlcalenBearerToken({ sub: "usr-f17", tenantId, roles, iat: nowSec, exp: nowSec + 3600 }, SECRET)}`,
  };
}

describe("R18-F17 Postgres/Object-Store Partitioning & Backup Prisma Route Suite", () => {
  it("runs authenticated POST/GET/PATCH/DELETE lifecycle with SHA-256 shard routing, PITR checksum, 409 lock, and immutable ledger", async () => {
    const { handlers, ledger } = createStoragePartitionHarness();
    const tenantId = "tenant-storage-alpha";
    const shardCount = 32;
    const expectedBucket =
      Number.parseInt(createHash("sha256").update(tenantId).digest("hex").slice(0, 8), 16) % shardCount;
    const expectedPartitionKey = `bookings_events_p${expectedBucket}_2026_12`;

    const postRes = await handlers.POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: {
          ...bearer(tenantId, ["operator"]),
          "content-type": "application/json",
          "idempotency-key": "f17-idem-1",
        },
        body: JSON.stringify({
          tableName: "bookings_events",
          shardCount,
          partitionMonth: "2026_12",
          backupBucket: "s3-alcalen-pitr-prod",
          pitrTargetIso: "2026-12-19T04:00:00.000Z",
          retentionDays: 90,
          p95ReadLatencyMs: 64.5,
          dependencyNodes: ["wal_archive", "base_backup", "catalog_commit"],
          dependencyEdges: [
            { from: "wal_archive", to: "base_backup" },
            { from: "base_backup", to: "catalog_commit" },
          ],
        }),
      })
    );
    expect(postRes.status).toBe(201);
    const created = (await postRes.json()) as {
      data: { id: string; version: number; payloadJson: string };
    };
    const payload = JSON.parse(created.data.payloadJson) as {
      contractVersion: string;
      shardBucket: number;
      partitionKey: string;
      backupChecksumSha256: string;
      retentionPolicyValid: boolean;
      slaReadP95Compliant: boolean;
    };
    expect(payload.contractVersion).toBe("internal.core.v1");
    expect(payload.shardBucket).toBe(expectedBucket);
    expect(payload.partitionKey).toBe(expectedPartitionKey);
    expect(payload.backupChecksumSha256).toMatch(/^[a-f0-9]{64}$/);
    expect(payload.retentionPolicyValid).toBe(true);
    expect(payload.slaReadP95Compliant).toBe(true);

    const getRes = await handlers.GET(
      new Request(`${BASE_URL}?id=${created.data.id}`, {
        method: "GET",
        headers: bearer(tenantId, ["auditor"]),
      })
    );
    expect(getRes.status).toBe(200);

    const conflictRes = await handlers.PATCH(
      new Request(BASE_URL, {
        method: "PATCH",
        headers: { ...bearer(tenantId, ["operator"]), "content-type": "application/json" },
        body: JSON.stringify({ id: created.data.id, expectedVersion: 99, status: "ARCHIVED" }),
      })
    );
    expect(conflictRes.status).toBe(409);

    const patchRes = await handlers.PATCH(
      new Request(BASE_URL, {
        method: "PATCH",
        headers: { ...bearer(tenantId, ["operator"]), "content-type": "application/json" },
        body: JSON.stringify({ id: created.data.id, expectedVersion: 1, status: "ARCHIVED" }),
      })
    );
    expect(patchRes.status).toBe(200);

    const deleteRes = await handlers.DELETE(
      new Request(`${BASE_URL}?id=${created.data.id}`, {
        method: "DELETE",
        headers: bearer(tenantId, ["admin"]),
      })
    );
    expect(deleteRes.status).toBe(200);
    expect(ledger.length).toBeGreaterThanOrEqual(1);
  });

  it("enforces fail-closed 401/403, cross-tenant IDOR isolation, and 400 DAG cycle rejection", async () => {
    const { handlers } = createStoragePartitionHarness();

    const unauth = await handlers.GET(new Request(BASE_URL));
    expect(unauth.status).toBe(401);

    const forbiddenCrossTenantQuery = await handlers.GET(
      new Request(`${BASE_URL}?tenantId=tenant-victim`, {
        method: "GET",
        headers: bearer("tenant-attacker", ["admin"]),
      })
    );
    expect(forbiddenCrossTenantQuery.status).toBe(403);

    const createdRes = await handlers.POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: {
          ...bearer("tenant-owner", ["operator"]),
          "content-type": "application/json",
          "idempotency-key": "f17-idor-seed",
        },
        body: JSON.stringify({
          tableName: "audit_partitions",
          shardCount: 16,
          partitionMonth: "2026_12",
          backupBucket: "s3-alcalen-pitr-prod",
          retentionDays: 30,
          p95ReadLatencyMs: 112,
        }),
      })
    );
    expect(createdRes.status).toBe(201);
    const created = (await createdRes.json()) as { data: { id: string; payloadJson: string } };
    const createdPayload = JSON.parse(created.data.payloadJson) as { slaReadP95Compliant: boolean };
    expect(createdPayload.slaReadP95Compliant).toBe(false);

    const forbiddenRoleDelete = await handlers.DELETE(
      new Request(`${BASE_URL}?id=${created.data.id}`, {
        method: "DELETE",
        headers: bearer("tenant-owner", ["auditor"]),
      })
    );
    expect(forbiddenRoleDelete.status).toBe(403);

    const idorGet = await handlers.GET(
      new Request(`${BASE_URL}?id=${created.data.id}`, {
        method: "GET",
        headers: bearer("tenant-other", ["admin"]),
      })
    );
    expect(idorGet.status).toBe(404);

    const idorPatch = await handlers.PATCH(
      new Request(BASE_URL, {
        method: "PATCH",
        headers: { ...bearer("tenant-other", ["admin"]), "content-type": "application/json" },
        body: JSON.stringify({ id: created.data.id, expectedVersion: 1, status: "ARCHIVED" }),
      })
    );
    expect(idorPatch.status).toBe(404);

    const cycleRes = await handlers.POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: { ...bearer("tenant-owner", ["operator"]), "content-type": "application/json" },
        body: JSON.stringify({
          tableName: "audit_partitions",
          shardCount: 16,
          partitionMonth: "2026_12",
          backupBucket: "s3-alcalen-pitr-prod",
          dependencyNodes: ["wal_archive", "snapshot_sync"],
          dependencyEdges: [
            { from: "wal_archive", to: "snapshot_sync" },
            { from: "snapshot_sync", to: "wal_archive" },
          ],
        }),
      })
    );
    expect(cycleRes.status).toBe(400);
  });
});
