import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import {
  type AlcalenAuthPrismaClient,
  createDbAlcalenAuthResolver,
  type PrismaApiKeyRecord,
  type PrismaMembershipRecord,
  type PrismaSessionRecord,
  sha256Hex,
} from "../../apps/api/v2/src/modules/alcalen/alcalen-db-auth";
import type {
  AlcalenStateModelDelegate,
  AlcalenStateRow,
  AlcalenUsageLedgerDelegate,
  AlcalenUsageLedgerRow,
} from "../../apps/api/v2/src/modules/alcalen/alcalen-prisma-types";
import {
  type CloudEventEnvelope,
  TenantCircuitBreaker,
  TenantTokenBucketLimiter,
  verifyHmacSignature,
} from "../../apps/api/v2/src/modules/alcalen/alcalen-resilience";
import { createCrmSyncedPrismaRouteHandlers } from "./crm_synced_prisma_repository";

const SIGNING_SECRET = "alcalen-r18-f02-test-signing-secret-2026";
const ROUTE_URL = "https://alcalen.local/api/v2/alcalen/crm-synced-instant-lead-qualification";

interface TestHarness {
  handlers: ReturnType<typeof createCrmSyncedPrismaRouteHandlers>;
  stateRows: Map<string, AlcalenStateRow>;
  usageRows: AlcalenUsageLedgerRow[];
  f02Delegate: AlcalenStateModelDelegate;
  usageDelegate: AlcalenUsageLedgerDelegate;
  authPrisma: AlcalenAuthPrismaClient;
  adminApiKey: string;
  otherTenantApiKey: string;
  viewerApiKey: string;
  sessionToken: string;
}

function createHarness(options?: {
  circuitBreaker?: TenantCircuitBreaker;
  rateLimiter?: TenantTokenBucketLimiter;
}): TestHarness {
  const stateRows = new Map<string, AlcalenStateRow>();
  const usageRows: AlcalenUsageLedgerRow[] = [];

  const f02Delegate: AlcalenStateModelDelegate = {
    create: vi.fn(async ({ data }) => {
      const now = new Date();
      const row: AlcalenStateRow = {
        ...data,
        deletedAt: null,
        createdAt: now,
        updatedAt: now,
      };
      stateRows.set(row.id, row);
      return row;
    }),
    upsert: vi.fn(async ({ where, create, update }) => {
      const { tenantId, idempotencyKey } = where.tenantId_idempotencyKey;
      const existing = Array.from(stateRows.values()).find(
        (r) => r.tenantId === tenantId && r.idempotencyKey === idempotencyKey
      );
      const now = new Date();
      if (existing) {
        const updated: AlcalenStateRow = {
          ...existing,
          status: update.status ?? existing.status,
          version: update.version ?? existing.version,
          payloadJson: update.payloadJson ?? existing.payloadJson,
          auditChecksum: update.auditChecksum ?? existing.auditChecksum,
          deletedAt: update.deletedAt !== undefined ? update.deletedAt : existing.deletedAt,
          updatedAt: now,
        };
        stateRows.set(updated.id, updated);
        return updated;
      }
      const created: AlcalenStateRow = {
        ...create,
        deletedAt: null,
        createdAt: now,
        updatedAt: now,
      };
      stateRows.set(created.id, created);
      return created;
    }),
    findFirst: vi.fn(async ({ where }) => {
      const match = Array.from(stateRows.values()).find((r) => {
        if (r.tenantId !== where.tenantId) {
          return false;
        }
        if (where.id !== undefined && r.id !== where.id) {
          return false;
        }
        if (where.idempotencyKey !== undefined && r.idempotencyKey !== where.idempotencyKey) {
          return false;
        }
        if (where.deletedAt === null && r.deletedAt !== null) {
          return false;
        }
        return true;
      });
      return match ?? null;
    }),
    findUnique: vi.fn(async ({ where }) => {
      if ("id" in where) {
        return stateRows.get(where.id) ?? null;
      }
      const { tenantId, idempotencyKey } = where.tenantId_idempotencyKey;
      const match = Array.from(stateRows.values()).find(
        (r) => r.tenantId === tenantId && r.idempotencyKey === idempotencyKey
      );
      return match ?? null;
    }),
    findMany: vi.fn(async ({ where, take }) => {
      const filtered = Array.from(stateRows.values())
        .filter((r) => {
          if (r.tenantId !== where.tenantId) {
            return false;
          }
          if (where.status !== undefined && r.status !== where.status) {
            return false;
          }
          if (where.deletedAt === null && r.deletedAt !== null) {
            return false;
          }
          return true;
        })
        .sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime());
      return take !== undefined ? filtered.slice(0, take) : filtered;
    }),
    updateMany: vi.fn(async ({ where, data }) => {
      let count = 0;
      for (const [id, row] of stateRows.entries()) {
        if (row.id !== where.id || row.tenantId !== where.tenantId) {
          continue;
        }
        if (where.version !== undefined && row.version !== where.version) {
          continue;
        }
        if (where.deletedAt === null && row.deletedAt !== null) {
          continue;
        }
        stateRows.set(id, {
          ...row,
          status: data.status ?? row.status,
          version: data.version ?? row.version,
          payloadJson: data.payloadJson ?? row.payloadJson,
          auditChecksum: data.auditChecksum ?? row.auditChecksum,
          deletedAt: data.deletedAt !== undefined ? data.deletedAt : row.deletedAt,
          updatedAt: new Date(),
        });
        count += 1;
      }
      return { count };
    }),
    deleteMany: vi.fn(async ({ where }) => {
      let count = 0;
      for (const [id, row] of stateRows.entries()) {
        if (row.tenantId !== where.tenantId) {
          continue;
        }
        if (where.id !== undefined && row.id !== where.id) {
          continue;
        }
        stateRows.delete(id);
        count += 1;
      }
      return { count };
    }),
  };

  const usageDelegate: AlcalenUsageLedgerDelegate = {
    create: vi.fn(async ({ data }) => {
      const row: AlcalenUsageLedgerRow = {
        ...data,
        createdAt: new Date(),
      };
      usageRows.push(row);
      return row;
    }),
    findMany: vi.fn(async ({ where, take }) => {
      const filtered = usageRows.filter((r) => {
        if (r.tenantId !== where.tenantId) {
          return false;
        }
        if (where.featureId !== undefined && r.featureId !== where.featureId) {
          return false;
        }
        return true;
      });
      return take !== undefined ? filtered.slice(0, take) : filtered;
    }),
  };

  const adminApiKey = "alc_live_admin_team42_key";
  const otherTenantApiKey = "alc_live_admin_team99_key";
  const viewerApiKey = "alc_live_viewer_team42_key";
  const sessionToken = "sess_valid_team42_operator";

  const apiKeyRecords = new Map<string, PrismaApiKeyRecord>([
    [
      sha256Hex(adminApiKey),
      {
        id: "key-admin-42",
        userId: 101,
        teamId: 42,
        hashedKey: sha256Hex(adminApiKey),
        expiresAt: new Date(Date.now() + 3_600_000),
        user: {
          id: 101,
          teams: [{ teamId: 42, userId: 101, accepted: true, role: "ADMIN" }],
        },
      },
    ],
    [
      sha256Hex(otherTenantApiKey),
      {
        id: "key-admin-99",
        userId: 202,
        teamId: 99,
        hashedKey: sha256Hex(otherTenantApiKey),
        expiresAt: new Date(Date.now() + 3_600_000),
        user: {
          id: 202,
          teams: [{ teamId: 99, userId: 202, accepted: true, role: "ADMIN" }],
        },
      },
    ],
    [
      sha256Hex(viewerApiKey),
      {
        id: "key-viewer-42",
        userId: 303,
        teamId: 42,
        hashedKey: sha256Hex(viewerApiKey),
        expiresAt: new Date(Date.now() + 3_600_000),
        user: {
          id: 303,
          teams: [{ teamId: 42, userId: 303, accepted: true, role: "MEMBER" }],
        },
      },
    ],
  ]);

  const sessionRecords = new Map<string, PrismaSessionRecord>([
    [
      sessionToken,
      {
        id: "sess-1",
        sessionToken,
        userId: 101,
        expires: new Date(Date.now() + 3_600_000),
        user: {
          id: 101,
          teams: [{ teamId: 42, userId: 101, accepted: true, role: "OPERATOR" }],
        },
      },
    ],
  ]);

  const memberships: PrismaMembershipRecord[] = [
    { teamId: 42, userId: 101, accepted: true, role: "OPERATOR" },
    { teamId: 99, userId: 202, accepted: true, role: "ADMIN" },
  ];

  const authPrisma: AlcalenAuthPrismaClient = {
    apiKey: {
      findUnique: vi.fn(async ({ where }) => apiKeyRecords.get(where.hashedKey) ?? null),
      update: vi.fn(async () => ({ ok: true })),
    },
    session: {
      findUnique: vi.fn(async ({ where }) => sessionRecords.get(where.sessionToken) ?? null),
    },
    membership: {
      findFirst: vi.fn(async ({ where }) => {
        const found = memberships.find(
          (m) => m.userId === where.userId && m.teamId === where.teamId && m.accepted === where.accepted
        );
        return found ?? null;
      }),
    },
  };

  const resolveAuth = createDbAlcalenAuthResolver({
    prisma: authPrisma,
    signingSecret: SIGNING_SECRET,
  });

  const handlers = createCrmSyncedPrismaRouteHandlers({
    prisma: {
      alcalenCoreF02State: f02Delegate,
      alcalenUsageLedger: usageDelegate,
    },
    resolveAuth,
    signingSecret: SIGNING_SECRET,
    circuitBreaker: options?.circuitBreaker,
    rateLimiter: options?.rateLimiter,
  });

  return {
    handlers,
    stateRows,
    usageRows,
    f02Delegate,
    usageDelegate,
    authPrisma,
    adminApiKey,
    otherTenantApiKey,
    viewerApiKey,
    sessionToken,
  };
}

describe("R18-F02 CRM-Synced Instant Lead Qualification — Prisma 4-Layer Suite", () => {
  it("fails closed with 401 on missing credentials and spoofed identity headers", async () => {
    const { handlers } = createHarness();

    const missingRes = await handlers.GET(new Request(ROUTE_URL, { method: "GET" }));
    expect(missingRes.status).toBe(401);
    const missingBody = (await missingRes.json()) as { error: { code: string } };
    expect(missingBody.error.code).toBe("UNAUTHORIZED");

    const spoofedRes = await handlers.POST(
      new Request(ROUTE_URL, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-actor-roles": "admin",
          "x-actor-permissions": "all",
        },
        body: JSON.stringify({
          leadEmail: "spoof@acme.io",
          companyDomain: "acme.io",
          crmProvider: "salesforce",
          annualContractValueUsd: 75000,
        }),
      })
    );
    expect(spoofedRes.status).toBe(401);
    const spoofedBody = (await spoofedRes.json()) as { error: { code: string } };
    expect(spoofedBody.error.code).toBe("SPOOFED_IDENTITY_REJECTED");
  });

  it("enforces 403 on cross-tenant access and viewer/member write attempts", async () => {
    const { handlers, adminApiKey, viewerApiKey } = createHarness();

    const crossTenantRes = await handlers.GET(
      new Request(`${ROUTE_URL}?tenantId=team-99`, {
        method: "GET",
        headers: { "x-api-key": adminApiKey },
      })
    );
    expect(crossTenantRes.status).toBe(403);
    const crossTenantBody = (await crossTenantRes.json()) as { error: { code: string } };
    expect(crossTenantBody.error.code).toBe("TENANT_MISMATCH");

    const viewerWriteRes = await handlers.POST(
      new Request(ROUTE_URL, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-api-key": viewerApiKey,
        },
        body: JSON.stringify({
          leadEmail: "buyer@contoso.com",
          companyDomain: "contoso.com",
          crmProvider: "hubspot",
          annualContractValueUsd: 25000,
        }),
      })
    );
    expect(viewerWriteRes.status).toBe(403);
    const viewerBody = (await viewerWriteRes.json()) as { error: { code: string } };
    expect(viewerBody.error.code).toBe("FORBIDDEN_ROLE");

    const viewerReadRes = await handlers.GET(
      new Request(ROUTE_URL, {
        method: "GET",
        headers: { "x-api-key": viewerApiKey },
      })
    );
    expect(viewerReadRes.status).toBe(200);
  });

  it("rejects invalid Zod payloads and cyclic routing DAGs with 400", async () => {
    const { handlers, adminApiKey } = createHarness();

    const badSchemaRes = await handlers.POST(
      new Request(ROUTE_URL, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-api-key": adminApiKey,
        },
        body: JSON.stringify({
          leadEmail: "not-an-email",
          companyDomain: "x",
          crmProvider: "unknown-crm",
          annualContractValueUsd: -10,
        }),
      })
    );
    expect(badSchemaRes.status).toBe(400);
    const badSchemaBody = (await badSchemaRes.json()) as { error: { code: string } };
    expect(badSchemaBody.error.code).toBe("VALIDATION_ERROR");

    const cyclicDagRes = await handlers.POST(
      new Request(ROUTE_URL, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-api-key": adminApiKey,
        },
        body: JSON.stringify({
          leadEmail: "ops@acme.io",
          companyDomain: "acme.io",
          crmProvider: "salesforce",
          annualContractValueUsd: 60000,
          routingNodes: ["enrich", "score", "assign"],
          routingEdges: [
            { from: "enrich", to: "score" },
            { from: "score", to: "assign" },
            { from: "assign", to: "enrich" },
          ],
        }),
      })
    );
    expect(cyclicDagRes.status).toBe(400);
    const cyclicBody = (await cyclicDagRes.json()) as {
      error: { code: string; cycleNodes: string[] };
    };
    expect(cyclicBody.error.code).toBe("DAG_CYCLE_DETECTED");
    expect(cyclicBody.error.cycleNodes).toEqual(expect.arrayContaining(["enrich", "score", "assign"]));
  });

  it("creates lead with 201, deduplicates with 200 on Idempotency-Key, verifies CloudEvents 1.0 HMAC signature, and calls live Prisma delegates", async () => {
    const { handlers, adminApiKey, f02Delegate, usageDelegate, usageRows } = createHarness();

    const payload = {
      leadEmail: "vp.sales@enterprise.io",
      companyDomain: "enterprise.io",
      crmProvider: "salesforce" as const,
      annualContractValueUsd: 120000,
      routingNodes: ["enrich", "score", "route"],
      routingEdges: [
        { from: "enrich", to: "score" },
        { from: "score", to: "route" },
      ],
    };

    const createRes = await handlers.POST(
      new Request(ROUTE_URL, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-api-key": adminApiKey,
          "Idempotency-Key": "lead-idem-001",
        },
        body: JSON.stringify(payload),
      })
    );
    expect(createRes.status).toBe(201);
    const createBody = (await createRes.json()) as {
      data: AlcalenStateRow;
      deduplicated: boolean;
      degraded: boolean;
      event: CloudEventEnvelope<{ recordId: string; deduplicated: boolean; degraded: boolean }>;
    };

    expect(createBody.deduplicated).toBe(false);
    expect(createBody.degraded).toBe(false);
    expect(createBody.data.status).toBe("ACTIVE");
    expect(createBody.data.version).toBe(1);

    const storedPayload = JSON.parse(createBody.data.payloadJson) as {
      qualificationTier: string;
      leadHash: string;
      degradedFallback: boolean;
    };
    const expectedHash = createHash("sha256")
      .update("team-42:vp.sales@enterprise.io:enterprise.io:salesforce", "utf8")
      .digest("hex");
    expect(storedPayload.qualificationTier).toBe("ENTERPRISE");
    expect(storedPayload).not.toHaveProperty("leadEmail");
    expect(storedPayload.leadHash).toBe(expectedHash);
    expect(storedPayload.leadHash).toHaveLength(64);
    expect(storedPayload.degradedFallback).toBe(false);

    // CloudEvents 1.0 envelope & HMAC-SHA256 signature verification
    expect(createBody.event.specversion).toBe("1.0");
    expect(createBody.event.source).toBe("/api/v2/alcalen/crm-synced-instant-lead-qualification");
    expect(createBody.event.type).toBe("com.meridian.r18.crm_synced_instant_lead_qualification.v1");
    expect(createBody.event.subject).toBe(createBody.data.id);
    expect(createBody.event.tenantid).toBe("team-42");

    const signedCanonical = JSON.stringify({
      specversion: createBody.event.specversion,
      id: createBody.event.id,
      source: createBody.event.source,
      type: createBody.event.type,
      subject: createBody.event.subject,
      time: createBody.event.time,
      tenantid: createBody.event.tenantid,
      data: createBody.event.data,
    });
    expect(verifyHmacSignature(signedCanonical, createBody.event.signature, SIGNING_SECRET)).toBe(true);
    expect(verifyHmacSignature(signedCanonical, createBody.event.signature, "wrong-secret")).toBe(false);

    expect(f02Delegate.upsert).toHaveBeenCalledTimes(1);
    expect(usageDelegate.create).toHaveBeenCalledTimes(1);
    expect(usageRows).toHaveLength(1);

    // Idempotent replay -> 200 without duplicating state or usage ledger
    const dedupRes = await handlers.POST(
      new Request(ROUTE_URL, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-api-key": adminApiKey,
          "Idempotency-Key": "lead-idem-001",
        },
        body: JSON.stringify(payload),
      })
    );
    expect(dedupRes.status).toBe(200);
    const dedupBody = (await dedupRes.json()) as {
      data: AlcalenStateRow;
      deduplicated: boolean;
    };
    expect(dedupBody.deduplicated).toBe(true);
    expect(dedupBody.data.id).toBe(createBody.data.id);
    expect(f02Delegate.upsert).toHaveBeenCalledTimes(1);
    expect(usageDelegate.create).toHaveBeenCalledTimes(1);
  });

  it("streams 200 text/event-stream SSE progress and snapshot frames when ?stream=sse", async () => {
    const { handlers, sessionToken, f02Delegate } = createHarness();

    await handlers.POST(
      new Request(ROUTE_URL, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          origin: new URL(ROUTE_URL).origin,
          cookie: `next-auth.session-token=${sessionToken}`,
        },
        body: JSON.stringify({
          leadEmail: "mid@growthco.com",
          companyDomain: "growthco.com",
          crmProvider: "hubspot",
          annualContractValueUsd: 18000,
        }),
      })
    );

    const sseRes = await handlers.GET(
      new Request(`${ROUTE_URL}?stream=sse`, {
        method: "GET",
        headers: {
          cookie: `next-auth.session-token=${sessionToken}`,
        },
      })
    );
    expect(sseRes.status).toBe(200);
    expect(sseRes.headers.get("Content-Type")).toContain("text/event-stream");
    expect(sseRes.headers.get("Cache-Control")).toBe("no-store");

    const sseText = await sseRes.text();
    expect(sseText).toContain("event: progress");
    expect(sseText).toContain("event: snapshot");
    expect(sseText).toContain('"featureId":"R18-F02"');
    expect(sseText).toContain("MID_MARKET");
    expect(f02Delegate.findMany).toHaveBeenCalledTimes(1);
  });

  it("enforces optimistic locking 409 on stale expectedVersion and preserves immutable usage ledger on soft DELETE", async () => {
    const { handlers, adminApiKey, f02Delegate, usageDelegate, usageRows } = createHarness();

    const createRes = await handlers.POST(
      new Request(ROUTE_URL, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-api-key": adminApiKey,
        },
        body: JSON.stringify({
          leadEmail: "founder@smbshop.co",
          companyDomain: "smbshop.co",
          crmProvider: "pipedrive",
          annualContractValueUsd: 4500,
        }),
      })
    );
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as { data: AlcalenStateRow };
    const stored = JSON.parse(created.data.payloadJson) as { qualificationTier: string };
    expect(stored.qualificationTier).toBe("SMB");

    // Valid PATCH v1 -> v2
    const patchOk = await handlers.PATCH(
      new Request(ROUTE_URL, {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          "x-api-key": adminApiKey,
        },
        body: JSON.stringify({
          id: created.data.id,
          expectedVersion: 1,
          status: "QUALIFIED",
          qualificationTier: "MID_MARKET",
        }),
      })
    );
    expect(patchOk.status).toBe(200);
    const patchedBody = (await patchOk.json()) as { data: AlcalenStateRow };
    expect(patchedBody.data.version).toBe(2);
    expect(patchedBody.data.status).toBe("QUALIFIED");

    // Stale expectedVersion: 1 -> 409 Conflict
    const patchConflict = await handlers.PATCH(
      new Request(ROUTE_URL, {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          "x-api-key": adminApiKey,
        },
        body: JSON.stringify({
          id: created.data.id,
          expectedVersion: 1,
          status: "DISQUALIFIED",
        }),
      })
    );
    expect(patchConflict.status).toBe(409);
    const conflictBody = (await patchConflict.json()) as { error: { code: string } };
    expect(conflictBody.error.code).toBe("VERSION_CONFLICT");

    const usageCountBeforeDelete = usageRows.length;
    expect(usageCountBeforeDelete).toBe(2);

    // Soft DELETE -> 200, record hidden from GET, immutable usage ledger untouched
    const deleteRes = await handlers.DELETE(
      new Request(`${ROUTE_URL}?id=${created.data.id}`, {
        method: "DELETE",
        headers: { "x-api-key": adminApiKey },
      })
    );
    expect(deleteRes.status).toBe(200);
    const deleteBody = (await deleteRes.json()) as { deleted: boolean; id: string };
    expect(deleteBody.deleted).toBe(true);
    expect(deleteBody.id).toBe(created.data.id);

    expect(f02Delegate.updateMany).toHaveBeenCalledTimes(2);
    expect(usageDelegate.create).toHaveBeenCalledTimes(3);
    expect(usageRows).toHaveLength(usageCountBeforeDelete + 1);

    const getAfterDelete = await handlers.GET(
      new Request(`${ROUTE_URL}?id=${created.data.id}`, {
        method: "GET",
        headers: { "x-api-key": adminApiKey },
      })
    );
    expect(getAfterDelete.status).toBe(404);
  });

  it("returns 429 on per-tenant rate limit exhaustion and activates per-tenant circuit breaker degraded fallback", async () => {
    const rateLimiter = new TenantTokenBucketLimiter(2, 0.0001);
    const circuitBreaker = new TenantCircuitBreaker(2, 30_000, 30_000);
    const { handlers, adminApiKey, otherTenantApiKey } = createHarness({
      rateLimiter,
      circuitBreaker,
    });

    // Trigger circuit breaker for team-42 only
    circuitBreaker.recordFailure("team-42");
    circuitBreaker.recordFailure("team-42");
    expect(circuitBreaker.isOpen("team-42")).toBe(true);
    expect(circuitBreaker.isOpen("team-99")).toBe(false);

    // Token 1 for team-42: succeeds in DEGRADED_FALLBACK mode
    const degradedRes = await handlers.POST(
      new Request(ROUTE_URL, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-api-key": adminApiKey,
        },
        body: JSON.stringify({
          leadEmail: "fallback@attio.co",
          companyDomain: "attio.co",
          crmProvider: "attio",
          annualContractValueUsd: 55000,
        }),
      })
    );
    expect(degradedRes.status).toBe(201);
    const degradedBody = (await degradedRes.json()) as {
      data: AlcalenStateRow;
      degraded: boolean;
    };
    expect(degradedBody.degraded).toBe(true);
    expect(degradedBody.data.status).toBe("DEGRADED_FALLBACK");
    const degradedPayload = JSON.parse(degradedBody.data.payloadJson) as {
      degradedFallback: boolean;
      qualificationTier: string;
    };
    expect(degradedPayload.degradedFallback).toBe(true);
    expect(degradedPayload.qualificationTier).toBe("ENTERPRISE");

    // Token 2 for team-42: GET succeeds
    const secondRes = await handlers.GET(
      new Request(ROUTE_URL, {
        method: "GET",
        headers: { "x-api-key": adminApiKey },
      })
    );
    expect(secondRes.status).toBe(200);

    // Token 3 for team-42: 429 RATE_LIMITED with Retry-After
    const rateLimitedRes = await handlers.GET(
      new Request(ROUTE_URL, {
        method: "GET",
        headers: { "x-api-key": adminApiKey },
      })
    );
    expect(rateLimitedRes.status).toBe(429);
    expect(Number(rateLimitedRes.headers.get("Retry-After"))).toBeGreaterThanOrEqual(1);
    const limitedBody = (await rateLimitedRes.json()) as { error: { code: string } };
    expect(limitedBody.error.code).toBe("RATE_LIMITED");

    // Tenant isolation: team-99 is neither rate-limited nor degraded
    const healthyOtherTenantRes = await handlers.POST(
      new Request(ROUTE_URL, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-api-key": otherTenantApiKey,
        },
        body: JSON.stringify({
          leadEmail: "cto@othercorp.com",
          companyDomain: "othercorp.com",
          crmProvider: "salesforce",
          annualContractValueUsd: 90000,
        }),
      })
    );
    expect(healthyOtherTenantRes.status).toBe(201);
    const otherBody = (await healthyOtherTenantRes.json()) as {
      data: AlcalenStateRow;
      degraded: boolean;
    };
    expect(otherBody.degraded).toBe(false);
    expect(otherBody.data.status).toBe("ACTIVE");
  });
});

it("rejects a session write without Origin before accepting its payload", async () => {
  const { handlers, sessionToken } = createHarness();
  const response = await handlers.POST(
    new Request(ROUTE_URL, {
      method: "POST",
      headers: { cookie: `next-auth.session-token=${sessionToken}` },
      body: "{}",
    })
  );
  expect(response.status).toBe(403);
  expect((await response.json()).error.code).toBe("INVALID_ORIGIN");
});
