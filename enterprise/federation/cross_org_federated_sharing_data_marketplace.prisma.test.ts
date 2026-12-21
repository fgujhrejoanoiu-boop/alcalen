import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { issueAlcalenBearerToken } from "../../apps/api/v2/src/modules/alcalen/alcalen-auth";
import { createDbAlcalenAuthResolver } from "../../apps/api/v2/src/modules/alcalen/alcalen-db-auth";
import type {
  AlcalenStateRow,
  AlcalenUsageLedgerRow,
} from "../../apps/api/v2/src/modules/alcalen/alcalen-prisma-types";
import {
  createFederationMarketplacePrismaRouteHandlers,
  type FederationMarketplacePrismaDeps,
  intersectCapabilities,
} from "./federation_marketplace_prisma_repository";

const SECRET = "alcalen-f37-federation-marketplace-signing-secret-2026-prod";
const BASE_URL = "https://app.alcalen.test/api/v2/alcalen/cross-org-federated-sharing-data-marketplace";

function createFederationMarketplaceHarness() {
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
    alcalenEcosystemFederationLinkF37: delegate,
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

  const deps: FederationMarketplacePrismaDeps = {
    prisma,
    resolveAuth: createDbAlcalenAuthResolver({ prisma, signingSecret: SECRET }),
    signingSecret: SECRET,
  };
  return { handlers: createFederationMarketplacePrismaRouteHandlers(deps), ledger };
}

function bearer(tenantId: string, roles: ("admin" | "operator" | "auditor")[]) {
  const nowSec = Math.floor(Date.now() / 1000);
  const token = issueAlcalenBearerToken(
    { sub: `usr-f37-${tenantId}`, tenantId, roles, iat: nowSec, exp: nowSec + 3600 },
    SECRET
  );
  return { authorization: `Bearer ${token}` };
}

beforeEach(() => {
  vi.stubEnv(
    "ALCALEN_PARTNER_GRANTS",
    JSON.stringify([
      {
        tenantId: "tenant-fed-1",
        partnerOrgId: "org-partner-meridian-eu",
        capabilities: ["calendar.freebusy", "schema.export"],
        expiresAt: new Date(Date.now() + 60000).toISOString(),
      },
    ])
  );
});
afterEach(() => vi.unstubAllEnvs());
describe("R18-F37 Cross-Org Federated Sharing & Data Marketplace Prisma Route Suite", () => {
  it("intersects, deduplicates, and sorts offered and requested capabilities", () => {
    const result = intersectCapabilities(
      ["dataset.read", " analytics.aggregate ", "schema.sync", "dataset.read"],
      ["schema.sync", "billing.export", "dataset.read", "schema.sync"]
    );
    expect(result).toEqual(["dataset.read", "schema.sync"]);
  });

  it("runs POST/idempotency/GET/PATCH/DELETE lifecycle with capability intersection, <50ms SLA, and 409 lock", async () => {
    const { handlers, ledger } = createFederationMarketplaceHarness();

    const createBody = {
      partnerOrgId: "org-partner-meridian-eu",
      offeredCapabilities: ["telemetry.read", "calendar.freebusy", "schema.export"],
      requestedCapabilities: ["schema.export", "calendar.freebusy", "pii.raw"],
      negotiationLatencyMs: 22,
      fedNodes: ["origin-org", "gateway", "partner-org"],
      fedEdges: [
        { from: "origin-org", to: "gateway" },
        { from: "gateway", to: "partner-org" },
      ],
    };

    const createRes = await handlers.POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: {
          ...bearer("tenant-fed-1", ["operator"]),
          "content-type": "application/json",
          "idempotency-key": "f37-idem-link-1",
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
      partnerOrgId: string;
      negotiatedCapabilities: string[];
      negotiationLatencyMs: number;
      federationLinkDigest: string;
      handshakeSignature: string;
      slaTargetNegotiationMs: number;
      slaCompliant: boolean;
    };
    expect(payload.contractVersion).toBe("internal.core.v1");
    expect(payload.partnerOrgId).toBe("org-partner-meridian-eu");
    expect(payload.negotiatedCapabilities).toEqual(["calendar.freebusy", "schema.export"]);
    expect(payload.negotiationLatencyMs).toBe(22);
    expect(payload.federationLinkDigest).toMatch(/^[a-f0-9]{64}$/);
    expect(payload.handshakeSignature).toMatch(/^[a-f0-9]{64}$/);
    expect(payload.slaTargetNegotiationMs).toBe(50);
    expect(payload.slaCompliant).toBe(true);

    const replayRes = await handlers.POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: {
          ...bearer("tenant-fed-1", ["operator"]),
          "content-type": "application/json",
          "idempotency-key": "f37-idem-link-1",
        },
        body: JSON.stringify(createBody),
      })
    );
    expect(replayRes.status).toBe(200);
    const replayed = (await replayRes.json()) as { data: { id: string } };
    expect(replayed.data.id).toBe(created.data.id);

    const slowRes = await handlers.POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: {
          ...bearer("tenant-fed-1", ["operator"]),
          "content-type": "application/json",
          "idempotency-key": "f37-idem-link-slow",
        },
        body: JSON.stringify({
          partnerOrgId: "org-partner-apac",
          offeredCapabilities: ["analytics.read"],
          requestedCapabilities: ["analytics.read"],
          negotiationLatencyMs: 65,
        }),
      })
    );
    expect(slowRes.status).toBe(201);
    const slowJson = (await slowRes.json()) as { data: { payloadJson: string } };
    const slowPayload = JSON.parse(slowJson.data.payloadJson) as {
      slaTargetNegotiationMs: number;
      slaCompliant: boolean;
    };
    expect(slowPayload.slaTargetNegotiationMs).toBe(50);
    expect(slowPayload.slaCompliant).toBe(false);

    const listRes = await handlers.GET(
      new Request(BASE_URL, { headers: bearer("tenant-fed-1", ["auditor"]) })
    );
    expect(listRes.status).toBe(200);
    const listed = (await listRes.json()) as { data: { id: string }[] };
    expect(listed.data.length).toBe(2);

    const conflictRes = await handlers.PATCH(
      new Request(BASE_URL, {
        method: "PATCH",
        headers: { ...bearer("tenant-fed-1", ["operator"]), "content-type": "application/json" },
        body: JSON.stringify({ id: created.data.id, expectedVersion: 99, status: "NEGOTIATED" }),
      })
    );
    expect(conflictRes.status).toBe(409);

    const patchRes = await handlers.PATCH(
      new Request(BASE_URL, {
        method: "PATCH",
        headers: { ...bearer("tenant-fed-1", ["operator"]), "content-type": "application/json" },
        body: JSON.stringify({
          id: created.data.id,
          expectedVersion: created.data.version,
          status: "NEGOTIATED",
          negotiationLatencyMs: 18,
        }),
      })
    );
    expect(patchRes.status).toBe(200);

    const delRes = await handlers.DELETE(
      new Request(`${BASE_URL}?id=${created.data.id}`, {
        method: "DELETE",
        headers: bearer("tenant-fed-1", ["admin"]),
      })
    );
    expect(delRes.status).toBe(200);
    expect(ledger.length).toBeGreaterThanOrEqual(1);
  });

  it("enforces fail-closed 401/403, cross-tenant IDOR isolation, and 400 DAG cycle rejection", async () => {
    const { handlers } = createFederationMarketplaceHarness();

    const unauth = await handlers.GET(new Request(BASE_URL));
    expect(unauth.status).toBe(401);

    const forbiddenPost = await handlers.POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: { ...bearer("tenant-a", ["auditor"]), "content-type": "application/json" },
        body: JSON.stringify({
          partnerOrgId: "org-a",
          offeredCapabilities: ["dataset.read"],
          requestedCapabilities: ["dataset.read"],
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
          "idempotency-key": "f37-tenant-a-link",
        },
        body: JSON.stringify({
          partnerOrgId: "org-partner-a",
          offeredCapabilities: ["metrics.share"],
          requestedCapabilities: ["metrics.share"],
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
          status: "REVOKED",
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
          partnerOrgId: "org-cycle",
          offeredCapabilities: ["dataset.read"],
          requestedCapabilities: ["dataset.read"],
          fedNodes: ["org-a", "org-b"],
          fedEdges: [
            { from: "org-a", to: "org-b" },
            { from: "org-b", to: "org-a" },
          ],
        }),
      })
    );
    expect(cyclicDag.status).toBe(400);
  });
});
