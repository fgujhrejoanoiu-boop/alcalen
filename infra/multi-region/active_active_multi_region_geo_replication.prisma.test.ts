import { describe, expect, it } from "vitest";
import { issueAlcalenBearerToken } from "../../apps/api/v2/src/modules/alcalen/alcalen-auth";
import {
  createDbAlcalenAuthResolver,
  type PrismaApiKeyRecord,
  sha256Hex,
} from "../../apps/api/v2/src/modules/alcalen/alcalen-db-auth";
import type {
  AlcalenStateRow,
  AlcalenUsageLedgerRow,
} from "../../apps/api/v2/src/modules/alcalen/alcalen-prisma-types";
import {
  computeShardRoutingTable,
  createMultiRegionPrismaRouteHandlers,
  type MultiRegionPrismaDeps,
} from "./multi_region_prisma_repository";

const SECRET = "alcalen-f36-multi-region-signing-secret-2026-prod";
const BASE_URL = "https://app.alcalen.test/api/v2/alcalen/active-active-multi-region-geo-replication";
const RAW_API_KEY = "alc_live_f36_operator_key_2026";

function createMultiRegionHarness() {
  const rows: AlcalenStateRow[] = [];
  const ledger: AlcalenUsageLedgerRow[] = [];
  const apiKeys: PrismaApiKeyRecord[] = [
    {
      id: "key-f36-team-42",
      userId: 42,
      teamId: 42,
      hashedKey: sha256Hex(RAW_API_KEY),
      expiresAt: new Date(Date.now() + 3_600_000),
      user: {
        id: 42,
        teams: [{ teamId: 42, userId: 42, accepted: true, role: "ADMIN" }],
      },
    },
  ];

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
    alcalenRegionalShardDirectoryF36: delegate,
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
      async findUnique({ where }: { where: { hashedKey: string } }) {
        return apiKeys.find((k) => k.hashedKey === where.hashedKey) ?? null;
      },
      async update() {
        return {};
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

  const deps: MultiRegionPrismaDeps = {
    prisma,
    resolveAuth: createDbAlcalenAuthResolver({ prisma, signingSecret: SECRET }),
    signingSecret: SECRET,
  };
  return { handlers: createMultiRegionPrismaRouteHandlers(deps), ledger };
}

function bearer(tenantId: string, roles: ("admin" | "operator" | "auditor")[]) {
  const nowSec = Math.floor(Date.now() / 1000);
  const token = issueAlcalenBearerToken(
    { sub: `usr-f36-${tenantId}`, tenantId, roles, iat: nowSec, exp: nowSec + 3600 },
    SECRET
  );
  return { authorization: `Bearer ${token}` };
}

describe("R18-F36 Active-Active Multi-Region Geo-Replication Prisma Route Suite", () => {
  it("runs POST/idempotency/GET/PATCH/DELETE lifecycle with shard routing table, <80ms TTFB SLA, and 409 lock", async () => {
    const { handlers, ledger } = createMultiRegionHarness();

    const createRes = await handlers.POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: {
          ...bearer("tenant-mr-1", ["operator"]),
          "content-type": "application/json",
          "idempotency-key": "f36-idem-sla-pass-1",
        },
        body: JSON.stringify({
          homeRegion: "us-east-1",
          replicaRegions: ["ap-south-1", "eu-central-1"],
          geoDnsPolicy: "latency",
          replicationLagMs: 14,
          edgeToRegionTtfbMs: 42,
          topologyNodes: ["edge-pop", "us-east-1", "eu-central-1", "ap-south-1"],
          topologyEdges: [
            { from: "edge-pop", to: "us-east-1" },
            { from: "us-east-1", to: "eu-central-1" },
            { from: "eu-central-1", to: "ap-south-1" },
          ],
        }),
      })
    );
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as {
      data: { id: string; version: number; payloadJson: string };
      deduplicated: boolean;
    };
    expect(created.deduplicated).toBe(false);

    const payload = JSON.parse(created.data.payloadJson) as {
      featureId: string;
      contractVersion: string;
      homeRegion: string;
      replicaRegions: string[];
      regionCount: number;
      geoDnsPolicy: string;
      replicationLagMs: number;
      edgeToRegionTtfbMs: number;
      shardTopologyDigest: string;
      routingTable: { region: string; role: string; priority: number; shardKeyHash: string }[];
      slaTargetTtfbMs: number;
      slaCompliant: boolean;
    };
    const expectedTable = computeShardRoutingTable({
      tenantId: "tenant-mr-1",
      homeRegion: "us-east-1",
      replicaRegions: ["ap-south-1", "eu-central-1"],
      geoDnsPolicy: "latency",
    });

    expect(payload.featureId).toBe("R18-F36");
    expect(payload.contractVersion).toBe("internal.core.v1");
    expect(payload.homeRegion).toBe("us-east-1");
    expect(payload.replicaRegions).toEqual(["ap-south-1", "eu-central-1"]);
    expect(payload.regionCount).toBe(3);
    expect(payload.geoDnsPolicy).toBe("latency");
    expect(payload.replicationLagMs).toBe(14);
    expect(payload.edgeToRegionTtfbMs).toBe(42);
    expect(payload.shardTopologyDigest).toMatch(/^[a-f0-9]{64}$/);
    expect(payload.shardTopologyDigest).toBe(expectedTable.shardTopologyDigest);
    expect(payload.routingTable).toEqual(expectedTable.routes);
    expect(payload.slaTargetTtfbMs).toBe(80);
    expect(payload.slaCompliant).toBe(true);

    const replayRes = await handlers.POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: {
          ...bearer("tenant-mr-1", ["operator"]),
          "content-type": "application/json",
          "idempotency-key": "f36-idem-sla-pass-1",
        },
        body: JSON.stringify({
          homeRegion: "us-east-1",
          replicaRegions: ["ap-south-1", "eu-central-1"],
          geoDnsPolicy: "latency",
          replicationLagMs: 14,
          edgeToRegionTtfbMs: 42,
        }),
      })
    );
    expect(replayRes.status).toBe(200);
    const replayed = (await replayRes.json()) as { data: { id: string }; deduplicated: boolean };
    expect(replayed.deduplicated).toBe(true);
    expect(replayed.data.id).toBe(created.data.id);

    const slowRes = await handlers.POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: {
          ...bearer("tenant-mr-1", ["operator"]),
          "content-type": "application/json",
          "idempotency-key": "f36-idem-sla-miss-2",
        },
        body: JSON.stringify({
          homeRegion: "eu-central-1",
          replicaRegions: ["us-west-2"],
          geoDnsPolicy: "failover",
          edgeToRegionTtfbMs: 95,
        }),
      })
    );
    expect(slowRes.status).toBe(201);
    const slowJson = (await slowRes.json()) as { data: { payloadJson: string } };
    const slowPayload = JSON.parse(slowJson.data.payloadJson) as {
      geoDnsPolicy: string;
      replicationLagMs: number;
      slaCompliant: boolean;
    };
    expect(slowPayload.geoDnsPolicy).toBe("failover");
    expect(slowPayload.replicationLagMs).toBe(18);
    expect(slowPayload.slaCompliant).toBe(false);

    const listRes = await handlers.GET(
      new Request(BASE_URL, { headers: bearer("tenant-mr-1", ["auditor"]) })
    );
    expect(listRes.status).toBe(200);
    const listed = (await listRes.json()) as { data: { id: string }[] };
    expect(listed.data.length).toBe(2);

    const conflictRes = await handlers.PATCH(
      new Request(BASE_URL, {
        method: "PATCH",
        headers: { ...bearer("tenant-mr-1", ["operator"]), "content-type": "application/json" },
        body: JSON.stringify({ id: created.data.id, expectedVersion: 99, status: "DRAINING" }),
      })
    );
    expect(conflictRes.status).toBe(409);

    const patchRes = await handlers.PATCH(
      new Request(BASE_URL, {
        method: "PATCH",
        headers: { ...bearer("tenant-mr-1", ["operator"]), "content-type": "application/json" },
        body: JSON.stringify({
          id: created.data.id,
          expectedVersion: created.data.version,
          status: "FAILOVER",
          edgeToRegionTtfbMs: 55,
        }),
      })
    );
    expect(patchRes.status).toBe(200);

    const delRes = await handlers.DELETE(
      new Request(`${BASE_URL}?id=${created.data.id}`, {
        method: "DELETE",
        headers: bearer("tenant-mr-1", ["admin"]),
      })
    );
    expect(delRes.status).toBe(200);
    expect(ledger.length).toBeGreaterThanOrEqual(1);
  });

  it("enforces DB API key auth, 401 without credentials, 403 cross-tenant IDOR, and 400 DAG cycle rejection", async () => {
    const { handlers } = createMultiRegionHarness();

    const unauth = await handlers.GET(new Request(BASE_URL));
    expect(unauth.status).toBe(401);

    const apiKeyCreate = await handlers.POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: {
          "x-api-key": RAW_API_KEY,
          "content-type": "application/json",
          "idempotency-key": "f36-apikey-create-1",
        },
        body: JSON.stringify({
          homeRegion: "ap-south-1",
          replicaRegions: ["us-east-1"],
          geoDnsPolicy: "geoproximity",
        }),
      })
    );
    expect(apiKeyCreate.status).toBe(201);

    const crossTenantIdorGet = await handlers.GET(
      new Request(`${BASE_URL}?tenantId=team-99`, {
        headers: { "x-api-key": RAW_API_KEY },
      })
    );
    expect(crossTenantIdorGet.status).toBe(403);

    const crossTenantIdorHeader = await handlers.GET(
      new Request(BASE_URL, {
        headers: {
          "x-api-key": RAW_API_KEY,
          "x-tenant-id": "team-99",
        },
      })
    );
    expect(crossTenantIdorHeader.status).toBe(403);

    const cyclicDag = await handlers.POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: { ...bearer("team-42", ["operator"]), "content-type": "application/json" },
        body: JSON.stringify({
          homeRegion: "us-east-1",
          replicaRegions: ["eu-central-1"],
          geoDnsPolicy: "latency",
          topologyNodes: ["us-east-1", "eu-central-1"],
          topologyEdges: [
            { from: "us-east-1", to: "eu-central-1" },
            { from: "eu-central-1", to: "us-east-1" },
          ],
        }),
      })
    );
    expect(cyclicDag.status).toBe(400);
  });
});
