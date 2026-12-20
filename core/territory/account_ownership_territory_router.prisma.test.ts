import { describe, expect, it } from "vitest";
import { issueAlcalenBearerToken } from "../../apps/api/v2/src/modules/alcalen/alcalen-auth";
import { createDbAlcalenAuthResolver } from "../../apps/api/v2/src/modules/alcalen/alcalen-db-auth";
import type {
  AlcalenStateRow,
  AlcalenUsageLedgerRow,
} from "../../apps/api/v2/src/modules/alcalen/alcalen-prisma-types";
import {
  createTerritoryRouterPrismaRouteHandlers,
  resolveAccountTerritory,
  type TerritoryRouterPrismaDeps,
} from "./territory_router_prisma_repository";

const SECRET = "alcalen-f42-territory-router-signing-secret-2026-prod";
const BASE_URL = "https://app.alcalen.test/api/v2/alcalen/account-ownership-territory-router";

function createTerritoryRouterHarness() {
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
    alcalenTerritoryRouteRuleF42: delegate,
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

  const deps: TerritoryRouterPrismaDeps = {
    prisma,
    resolveAuth: createDbAlcalenAuthResolver({ prisma, signingSecret: SECRET }),
    signingSecret: SECRET,
  };
  return { handlers: createTerritoryRouterPrismaRouteHandlers(deps), ledger };
}

function bearer(tenantId: string, roles: ("admin" | "operator" | "auditor")[]) {
  const nowSec = Math.floor(Date.now() / 1000);
  const token = issueAlcalenBearerToken(
    { sub: `usr-f42-${tenantId}`, tenantId, roles, iat: nowSec, exp: nowSec + 3600 },
    SECRET
  );
  return { authorization: `Bearer ${token}` };
}

describe("R18-F42 Account-Ownership & Territory Router Prisma Route Suite", () => {
  it("resolves territory deterministically with SHA-256 digest and >= 99.8% accuracy KPI", () => {
    const first = resolveAccountTerritory({
      accountDomain: "  AcmeCorp.COM ",
      geoRegion: "EMEA",
      firmographicTier: "enterprise",
      ownerAeId: "ae-emea-01",
      crmDeltaCursor: "delta-1042",
      routeAccuracyPct: 99.9,
    });
    const second = resolveAccountTerritory({
      accountDomain: "acmecorp.com",
      geoRegion: "EMEA",
      firmographicTier: "enterprise",
      ownerAeId: "ae-emea-01",
      crmDeltaCursor: "delta-1042",
      routeAccuracyPct: 99.9,
    });

    expect(first.accountDomain).toBe("acmecorp.com");
    expect(first.territoryKey).toBe("emea-enterprise");
    expect(first.routingPriority).toBe(1);
    expect(first.territoryRuleDigest).toMatch(/^[a-f0-9]{64}$/);
    expect(first.territoryRuleDigest).toBe(second.territoryRuleDigest);
    expect(first.slaTargetAccuracyPct).toBe(99.8);
    expect(first.slaCompliant).toBe(true);
  });

  it("runs POST/idempotency/GET/PATCH/DELETE lifecycle with >=99.8% KPI and 409 optimistic lock", async () => {
    const { handlers, ledger } = createTerritoryRouterHarness();

    const createBody = {
      accountDomain: "Enterprise-Example.io",
      geoRegion: "NA",
      firmographicTier: "enterprise",
      ownerAeId: "ae-na-west-14",
      crmDeltaCursor: "crm-cur-2026-09",
      routeAccuracyPct: 99.9,
      territoryNodes: ["crm-ingest", "geo-matcher", "ae-owner"],
      territoryEdges: [
        { from: "crm-ingest", to: "geo-matcher" },
        { from: "geo-matcher", to: "ae-owner" },
      ],
    };

    const createRes = await handlers.POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: {
          ...bearer("tenant-ter-1", ["operator"]),
          "content-type": "application/json",
          "idempotency-key": "f42-idem-rule-1",
        },
        body: JSON.stringify(createBody),
      })
    );
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as {
      data: { id: string; version: number; payloadJson: string };
    };
    const payload = JSON.parse(created.data.payloadJson) as {
      contractVersion: string;
      accountDomain: string;
      geoRegion: string;
      firmographicTier: string;
      ownerAeId: string;
      territoryKey: string;
      routeAccuracyPct: number;
      territoryRuleDigest: string;
      routeSignature: string;
      slaTargetAccuracyPct: number;
      slaCompliant: boolean;
    };
    expect(payload.contractVersion).toBe("internal.core.v1");
    expect(payload.accountDomain).toBe("enterprise-example.io");
    expect(payload.geoRegion).toBe("NA");
    expect(payload.firmographicTier).toBe("enterprise");
    expect(payload.ownerAeId).toBe("ae-na-west-14");
    expect(payload.territoryKey).toBe("na-enterprise");
    expect(payload.routeAccuracyPct).toBe(99.9);
    expect(payload.territoryRuleDigest).toMatch(/^[a-f0-9]{64}$/);
    expect(payload.routeSignature).toMatch(/^[a-f0-9]{64}$/);
    expect(payload.slaTargetAccuracyPct).toBe(99.8);
    expect(payload.slaCompliant).toBe(true);

    const replayRes = await handlers.POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: {
          ...bearer("tenant-ter-1", ["operator"]),
          "content-type": "application/json",
          "idempotency-key": "f42-idem-rule-1",
        },
        body: JSON.stringify(createBody),
      })
    );
    expect(replayRes.status).toBe(200);
    const replayed = (await replayRes.json()) as { data: { id: string } };
    expect(replayed.data.id).toBe(created.data.id);

    const belowSlaRes = await handlers.POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: {
          ...bearer("tenant-ter-1", ["operator"]),
          "content-type": "application/json",
          "idempotency-key": "f42-idem-rule-degraded",
        },
        body: JSON.stringify({
          accountDomain: "apac-smb.example",
          geoRegion: "APAC",
          firmographicTier: "smb",
          ownerAeId: "ae-apac-03",
          routeAccuracyPct: 99.2,
        }),
      })
    );
    expect(belowSlaRes.status).toBe(201);
    const belowSlaJson = (await belowSlaRes.json()) as { data: { payloadJson: string } };
    const belowSlaPayload = JSON.parse(belowSlaJson.data.payloadJson) as {
      slaTargetAccuracyPct: number;
      slaCompliant: boolean;
    };
    expect(belowSlaPayload.slaTargetAccuracyPct).toBe(99.8);
    expect(belowSlaPayload.slaCompliant).toBe(false);

    const listRes = await handlers.GET(
      new Request(BASE_URL, { headers: bearer("tenant-ter-1", ["auditor"]) })
    );
    expect(listRes.status).toBe(200);
    const listed = (await listRes.json()) as { data: { id: string }[] };
    expect(listed.data.length).toBe(2);

    const conflictRes = await handlers.PATCH(
      new Request(BASE_URL, {
        method: "PATCH",
        headers: { ...bearer("tenant-ter-1", ["operator"]), "content-type": "application/json" },
        body: JSON.stringify({ id: created.data.id, expectedVersion: 99, status: "SYNCED" }),
      })
    );
    expect(conflictRes.status).toBe(409);

    const patchRes = await handlers.PATCH(
      new Request(BASE_URL, {
        method: "PATCH",
        headers: { ...bearer("tenant-ter-1", ["operator"]), "content-type": "application/json" },
        body: JSON.stringify({
          id: created.data.id,
          expectedVersion: created.data.version,
          status: "SYNCED",
          routeAccuracyPct: 99.95,
        }),
      })
    );
    expect(patchRes.status).toBe(200);

    const delRes = await handlers.DELETE(
      new Request(`${BASE_URL}?id=${created.data.id}`, {
        method: "DELETE",
        headers: bearer("tenant-ter-1", ["admin"]),
      })
    );
    expect(delRes.status).toBe(200);
    expect(ledger.length).toBeGreaterThanOrEqual(1);
  });

  it("enforces fail-closed 401/403, cross-tenant IDOR isolation, and 400 DAG cycle rejection", async () => {
    const { handlers } = createTerritoryRouterHarness();

    const unauth = await handlers.GET(new Request(BASE_URL));
    expect(unauth.status).toBe(401);

    const forbiddenPost = await handlers.POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: { ...bearer("tenant-a", ["auditor"]), "content-type": "application/json" },
        body: JSON.stringify({
          accountDomain: "alpha.example.com",
          geoRegion: "LATAM",
          firmographicTier: "mid_market",
          ownerAeId: "ae-latam-02",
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
          "idempotency-key": "f42-tenant-a-rule",
        },
        body: JSON.stringify({
          accountDomain: "tenant-a.example.com",
          geoRegion: "EMEA",
          firmographicTier: "mid_market",
          ownerAeId: "ae-emea-09",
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
          status: "REBALANCING",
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
          accountDomain: "cycle.example.com",
          geoRegion: "NA",
          firmographicTier: "smb",
          ownerAeId: "ae-na-cycle",
          territoryNodes: ["rule-a", "rule-b"],
          territoryEdges: [
            { from: "rule-a", to: "rule-b" },
            { from: "rule-b", to: "rule-a" },
          ],
        }),
      })
    );
    expect(cyclicDag.status).toBe(400);
  });
});
