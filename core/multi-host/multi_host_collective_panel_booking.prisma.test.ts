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
import { createMultiHostPrismaRouteHandlers } from "./multi_host_prisma_repository";

const SIGNING_SECRET = "alcalen-r18-f03-test-signing-secret-2026";
const ROUTE_URL = "https://alcalen.test/api/v2/alcalen/multi-host-collective-panel-booking";

const ADMIN_API_KEY = "ak_live_r18_f03_admin_team101";
const MEMBER_API_KEY = "ak_live_r18_f03_member_team101";
const OTHER_TENANT_API_KEY = "ak_live_r18_f03_admin_team202";
const EXPIRED_API_KEY = "ak_live_r18_f03_expired_team101";
const VALID_SESSION_TOKEN = "sess_r18_f03_operator_team101";

interface TestHarness {
  handlers: ReturnType<typeof createMultiHostPrismaRouteHandlers>;
  stateRows: AlcalenStateRow[];
  usageRows: AlcalenUsageLedgerRow[];
  prisma: {
    alcalenCoreF03State: AlcalenStateModelDelegate;
    alcalenUsageLedger: AlcalenUsageLedgerDelegate;
    apiKey: AlcalenAuthPrismaClient["apiKey"];
    session: AlcalenAuthPrismaClient["session"];
    membership: AlcalenAuthPrismaClient["membership"];
  };
  circuitBreaker: TenantCircuitBreaker;
  rateLimiter: TenantTokenBucketLimiter;
}

function createHarness(options?: {
  rateLimitCapacity?: number;
  rateLimitRefillPerSecond?: number;
  nowMs?: () => number;
}): TestHarness {
  const stateRows: AlcalenStateRow[] = [];
  const usageRows: AlcalenUsageLedgerRow[] = [];
  const nowFn = options?.nowMs ?? (() => Date.now());

  const apiKeyRecords: PrismaApiKeyRecord[] = [
    {
      id: "key-admin-101",
      userId: 10,
      teamId: 101,
      hashedKey: sha256Hex(ADMIN_API_KEY),
      expiresAt: new Date(nowFn() + 3_600_000),
      user: {
        id: 10,
        teams: [{ teamId: 101, userId: 10, accepted: true, role: "ADMIN" }],
      },
    },
    {
      id: "key-member-101",
      userId: 11,
      teamId: 101,
      hashedKey: sha256Hex(MEMBER_API_KEY),
      expiresAt: new Date(nowFn() + 3_600_000),
      user: {
        id: 11,
        teams: [{ teamId: 101, userId: 11, accepted: true, role: "MEMBER" }],
      },
    },
    {
      id: "key-admin-202",
      userId: 20,
      teamId: 202,
      hashedKey: sha256Hex(OTHER_TENANT_API_KEY),
      expiresAt: new Date(nowFn() + 3_600_000),
      user: {
        id: 20,
        teams: [{ teamId: 202, userId: 20, accepted: true, role: "OWNER" }],
      },
    },
    {
      id: "key-expired-101",
      userId: 12,
      teamId: 101,
      hashedKey: sha256Hex(EXPIRED_API_KEY),
      expiresAt: new Date(nowFn() - 60_000),
      user: {
        id: 12,
        teams: [{ teamId: 101, userId: 12, accepted: true, role: "ADMIN" }],
      },
    },
  ];

  const memberships: PrismaMembershipRecord[] = [
    { teamId: 101, userId: 15, accepted: true, role: "OPERATOR" },
  ];

  const sessions: PrismaSessionRecord[] = [
    {
      id: "sess-15",
      sessionToken: VALID_SESSION_TOKEN,
      userId: 15,
      expires: new Date(nowFn() + 3_600_000),
      user: {
        id: 15,
        teams: memberships,
      },
    },
  ];

  const alcalenCoreF03State: AlcalenStateModelDelegate = {
    create: vi.fn(async ({ data }) => {
      const now = new Date(nowFn());
      const row: AlcalenStateRow = {
        ...data,
        deletedAt: null,
        createdAt: now,
        updatedAt: now,
      };
      stateRows.push(row);
      return row;
    }),
    upsert: vi.fn(async ({ where, create, update }) => {
      const existing = stateRows.find(
        (r) =>
          r.tenantId === where.tenantId_idempotencyKey.tenantId &&
          r.idempotencyKey === where.tenantId_idempotencyKey.idempotencyKey
      );
      const now = new Date(nowFn());
      if (existing) {
        if (update.status !== undefined) existing.status = update.status;
        if (update.version !== undefined) existing.version = update.version;
        if (update.payloadJson !== undefined) existing.payloadJson = update.payloadJson;
        if (update.auditChecksum !== undefined) existing.auditChecksum = update.auditChecksum;
        if (update.deletedAt !== undefined) existing.deletedAt = update.deletedAt;
        existing.updatedAt = now;
        return { ...existing };
      }
      const created: AlcalenStateRow = {
        ...create,
        deletedAt: null,
        createdAt: now,
        updatedAt: now,
      };
      stateRows.push(created);
      return { ...created };
    }),
    findFirst: vi.fn(async ({ where }) => {
      const match = stateRows.find((r) => {
        if (r.tenantId !== where.tenantId) return false;
        if (where.id !== undefined && r.id !== where.id) return false;
        if (where.idempotencyKey !== undefined && r.idempotencyKey !== where.idempotencyKey) {
          return false;
        }
        if (where.deletedAt === null && r.deletedAt !== null) return false;
        return true;
      });
      return match ? { ...match } : null;
    }),
    findUnique: vi.fn(async ({ where }) => {
      if ("id" in where) {
        const match = stateRows.find((r) => r.id === where.id);
        return match ? { ...match } : null;
      }
      const match = stateRows.find(
        (r) =>
          r.tenantId === where.tenantId_idempotencyKey.tenantId &&
          r.idempotencyKey === where.tenantId_idempotencyKey.idempotencyKey
      );
      return match ? { ...match } : null;
    }),
    findMany: vi.fn(async ({ where, take }) => {
      const filtered = stateRows
        .filter((r) => {
          if (r.tenantId !== where.tenantId) return false;
          if (where.status !== undefined && r.status !== where.status) return false;
          if (where.deletedAt === null && r.deletedAt !== null) return false;
          return true;
        })
        .sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime());
      return (take ? filtered.slice(0, take) : filtered).map((r) => ({ ...r }));
    }),
    updateMany: vi.fn(async ({ where, data }) => {
      let count = 0;
      const now = new Date(nowFn());
      for (const row of stateRows) {
        if (row.id !== where.id || row.tenantId !== where.tenantId) continue;
        if (where.version !== undefined && row.version !== where.version) continue;
        if (where.deletedAt === null && row.deletedAt !== null) continue;
        if (data.status !== undefined) row.status = data.status;
        if (data.version !== undefined) row.version = data.version;
        if (data.payloadJson !== undefined) row.payloadJson = data.payloadJson;
        if (data.auditChecksum !== undefined) row.auditChecksum = data.auditChecksum;
        if (data.deletedAt !== undefined) row.deletedAt = data.deletedAt;
        row.updatedAt = now;
        count += 1;
      }
      return { count };
    }),
    deleteMany: vi.fn(async ({ where }) => {
      let count = 0;
      for (let i = stateRows.length - 1; i >= 0; i -= 1) {
        const row = stateRows[i];
        if (!row) continue;
        if (row.tenantId !== where.tenantId) continue;
        if (where.id !== undefined && row.id !== where.id) continue;
        stateRows.splice(i, 1);
        count += 1;
      }
      return { count };
    }),
  };

  const alcalenUsageLedger: AlcalenUsageLedgerDelegate = {
    create: vi.fn(async ({ data }) => {
      const row: AlcalenUsageLedgerRow = {
        ...data,
        createdAt: new Date(nowFn()),
      };
      usageRows.push(row);
      return { ...row };
    }),
    findMany: vi.fn(async ({ where, take }) => {
      const filtered = usageRows.filter((r) => {
        if (r.tenantId !== where.tenantId) return false;
        if (where.featureId !== undefined && r.featureId !== where.featureId) return false;
        return true;
      });
      return (take ? filtered.slice(0, take) : filtered).map((r) => ({ ...r }));
    }),
  };

  const apiKey: AlcalenAuthPrismaClient["apiKey"] = {
    findUnique: vi.fn(async ({ where }) => {
      return apiKeyRecords.find((k) => k.hashedKey === where.hashedKey) ?? null;
    }),
    update: vi.fn(async () => ({})),
  };

  const session: AlcalenAuthPrismaClient["session"] = {
    findUnique: vi.fn(async ({ where }) => {
      return sessions.find((s) => s.sessionToken === where.sessionToken) ?? null;
    }),
  };

  const membership: AlcalenAuthPrismaClient["membership"] = {
    findFirst: vi.fn(async ({ where }) => {
      return (
        memberships.find(
          (m) => m.userId === where.userId && m.teamId === where.teamId && m.accepted === where.accepted
        ) ?? null
      );
    }),
  };

  const resolveAuth = createDbAlcalenAuthResolver({
    prisma: { apiKey, session, membership },
    signingSecret: SIGNING_SECRET,
    nowMs: nowFn,
  });

  const circuitBreaker = new TenantCircuitBreaker(5, 30_000, 30_000, nowFn);
  const rateLimiter = new TenantTokenBucketLimiter(
    options?.rateLimitCapacity ?? 60,
    options?.rateLimitRefillPerSecond ?? 1,
    nowFn
  );

  const handlers = createMultiHostPrismaRouteHandlers({
    prisma: { alcalenCoreF03State, alcalenUsageLedger },
    resolveAuth,
    signingSecret: SIGNING_SECRET,
    circuitBreaker,
    rateLimiter,
  });

  return {
    handlers,
    stateRows,
    usageRows,
    prisma: { alcalenCoreF03State, alcalenUsageLedger, apiKey, session, membership },
    circuitBreaker,
    rateLimiter,
  };
}

describe("R18-F03 Multi-Host Collective & Panel Booking Prisma Route Handlers", () => {
  it("enforces fail-closed 401 and 403 DB-backed auth", async () => {
    const { handlers, prisma } = createHarness();

    const missingCredsRes = await handlers.GET(new Request(ROUTE_URL, { method: "GET" }));
    expect(missingCredsRes.status).toBe(401);
    const missingBody = (await missingCredsRes.json()) as { error: { code: string } };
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
          panelName: "Spoofed Panel",
          hostIds: ["host-1", "host-2"],
          quorumRequired: 2,
        }),
      })
    );
    expect(spoofedRes.status).toBe(401);
    const spoofedBody = (await spoofedRes.json()) as { error: { code: string } };
    expect(spoofedBody.error.code).toBe("SPOOFED_IDENTITY_REJECTED");

    const expiredKeyRes = await handlers.GET(
      new Request(ROUTE_URL, {
        method: "GET",
        headers: { "x-api-key": EXPIRED_API_KEY },
      })
    );
    expect(expiredKeyRes.status).toBe(401);
    const expiredBody = (await expiredKeyRes.json()) as { error: { code: string } };
    expect(expiredBody.error.code).toBe("TOKEN_EXPIRED");

    const forbiddenRoleRes = await handlers.POST(
      new Request(ROUTE_URL, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-api-key": MEMBER_API_KEY,
        },
        body: JSON.stringify({
          panelName: "Member Attempt",
          hostIds: ["host-1", "host-2"],
          quorumRequired: 2,
        }),
      })
    );
    expect(forbiddenRoleRes.status).toBe(403);
    const roleBody = (await forbiddenRoleRes.json()) as { error: { code: string } };
    expect(roleBody.error.code).toBe("FORBIDDEN_ROLE");

    const crossTenantRes = await handlers.GET(
      new Request(`${ROUTE_URL}?tenantId=team-202`, {
        method: "GET",
        headers: { "x-api-key": ADMIN_API_KEY },
      })
    );
    expect(crossTenantRes.status).toBe(403);
    const tenantBody = (await crossTenantRes.json()) as { error: { code: string } };
    expect(tenantBody.error.code).toBe("TENANT_MISMATCH");

    expect(prisma.apiKey.findUnique).toHaveBeenCalledTimes(3);
  });

  it("rejects invalid JSON, Zod violations, and cyclic dependency DAGs with 400", async () => {
    const { handlers, prisma } = createHarness();

    const invalidJsonRes = await handlers.POST(
      new Request(ROUTE_URL, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-api-key": ADMIN_API_KEY,
        },
        body: "{bad-json",
      })
    );
    expect(invalidJsonRes.status).toBe(400);
    const invalidJsonBody = (await invalidJsonRes.json()) as { error: { code: string } };
    expect(invalidJsonBody.error.code).toBe("INVALID_JSON");

    const zodFailRes = await handlers.POST(
      new Request(ROUTE_URL, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-api-key": ADMIN_API_KEY,
        },
        body: JSON.stringify({
          panelName: "X",
          hostIds: ["only-one-host"],
          quorumRequired: 0,
        }),
      })
    );
    expect(zodFailRes.status).toBe(400);
    const zodBody = (await zodFailRes.json()) as { error: { code: string; issues: unknown[] } };
    expect(zodBody.error.code).toBe("VALIDATION_ERROR");
    expect(zodBody.error.issues.length).toBeGreaterThanOrEqual(3);

    const cyclicDagRes = await handlers.POST(
      new Request(ROUTE_URL, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-api-key": ADMIN_API_KEY,
        },
        body: JSON.stringify({
          panelName: "Cyclic Interview Panel",
          hostIds: ["host-a", "host-b"],
          quorumRequired: 2,
          dependencyNodes: ["host-a", "host-b"],
          dependencyEdges: [
            { from: "host-a", to: "host-b" },
            { from: "host-b", to: "host-a" },
          ],
        }),
      })
    );
    expect(cyclicDagRes.status).toBe(400);
    const cyclicBody = (await cyclicDagRes.json()) as {
      error: { code: string; cycleNodes: string[] };
    };
    expect(cyclicBody.error.code).toBe("DAG_CYCLE_DETECTED");
    expect(cyclicBody.error.cycleNodes).toEqual(expect.arrayContaining(["host-a", "host-b"]));
    expect(prisma.alcalenCoreF03State.upsert).not.toHaveBeenCalled();
  });

  it("creates panel booking (201), deduplicates Idempotency-Key (200), and emits signed CloudEvents 1.0", async () => {
    const { handlers, prisma, usageRows } = createHarness();

    const payload = {
      panelName: "Staff Architecture Loop",
      hostIds: ["host-eng-1", "host-eng-2", "host-pm-3"],
      quorumRequired: 2,
      lamportClock: 7,
      dependencyNodes: ["host-eng-1", "host-eng-2", "host-pm-3"],
      dependencyEdges: [
        { from: "host-eng-1", to: "host-eng-2" },
        { from: "host-eng-2", to: "host-pm-3" },
      ],
    };

    const createRes = await handlers.POST(
      new Request(ROUTE_URL, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-api-key": ADMIN_API_KEY,
          "Idempotency-Key": "idem-panel-r18-f03-001",
        },
        body: JSON.stringify(payload),
      })
    );
    expect(createRes.status).toBe(201);
    const createdBody = (await createRes.json()) as {
      data: AlcalenStateRow;
      deduplicated: boolean;
      degraded: boolean;
      event: CloudEventEnvelope<{ recordId: string; deduplicated: boolean; degraded: boolean }>;
    };
    expect(createdBody.deduplicated).toBe(false);
    expect(createdBody.degraded).toBe(false);
    expect(createdBody.data.status).toBe("ACTIVE");
    expect(createdBody.data.version).toBe(1);

    const parsedDomain = JSON.parse(createdBody.data.payloadJson) as {
      panelName: string;
      hostIds: string[];
      quorumRequired: number;
      quorumSatisfied: boolean;
      lamportClock: number;
      snapshotDigest: string;
      degradedFallback: boolean;
    };
    expect(parsedDomain.panelName).toBe("Staff Architecture Loop");
    expect(parsedDomain.lamportClock).toBe(8);
    expect(parsedDomain.quorumSatisfied).toBe(true);
    expect(parsedDomain.snapshotDigest).toMatch(/^[a-f0-9]{64}$/);
    expect(parsedDomain.degradedFallback).toBe(false);

    expect(createdBody.event.specversion).toBe("1.0");
    expect(createdBody.event.type).toBe("com.meridian.r18.multi_host_collective_panel_booking.v1");
    expect(createdBody.event.source).toBe("/api/v2/alcalen/multi-host-collective-panel-booking");
    expect(createdBody.event.subject).toBe(createdBody.data.id);
    expect(createdBody.event.tenantid).toBe("team-101");

    const canonicalEventPayload = JSON.stringify({
      specversion: createdBody.event.specversion,
      id: createdBody.event.id,
      source: createdBody.event.source,
      type: createdBody.event.type,
      subject: createdBody.event.subject,
      time: createdBody.event.time,
      tenantid: createdBody.event.tenantid,
      data: createdBody.event.data,
    });
    expect(verifyHmacSignature(canonicalEventPayload, createdBody.event.signature, SIGNING_SECRET)).toBe(
      true
    );

    const dedupRes = await handlers.POST(
      new Request(ROUTE_URL, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-api-key": ADMIN_API_KEY,
          "Idempotency-Key": "idem-panel-r18-f03-001",
        },
        body: JSON.stringify(payload),
      })
    );
    expect(dedupRes.status).toBe(200);
    const dedupBody = (await dedupRes.json()) as { data: AlcalenStateRow; deduplicated: boolean };
    expect(dedupBody.deduplicated).toBe(true);
    expect(dedupBody.data.id).toBe(createdBody.data.id);

    expect(prisma.alcalenCoreF03State.upsert).toHaveBeenCalledTimes(1);
    expect(prisma.alcalenUsageLedger.create).toHaveBeenCalledTimes(1);
    expect(usageRows).toHaveLength(1);
    expect(usageRows[0]?.featureId).toBe("R18-F03");
    expect(usageRows[0]?.operation).toBe("CREATE");
  });

  it("streams active panel bookings over SSE (200 text/event-stream) and supports degraded fallback", async () => {
    const { handlers, circuitBreaker } = createHarness();

    circuitBreaker.forceOpen("team-101", 60_000);
    const createRes = await handlers.POST(
      new Request(ROUTE_URL, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          origin: new URL(ROUTE_URL).origin,
          cookie: `alcalen.session-token=${VALID_SESSION_TOKEN}`,
          "x-tenant-id": "team-101",
        },
        body: JSON.stringify({
          panelName: "Degraded Quorum Panel",
          hostIds: ["host-1", "host-2"],
          quorumRequired: 3,
        }),
      })
    );
    expect(createRes.status).toBe(201);
    const createBody = (await createRes.json()) as { data: AlcalenStateRow; degraded: boolean };
    expect(createBody.degraded).toBe(true);
    expect(createBody.data.status).toBe("DEGRADED_FALLBACK");
    const parsedDomain = JSON.parse(createBody.data.payloadJson) as {
      quorumSatisfied: boolean;
      degradedFallback: boolean;
      lamportClock: number;
    };
    expect(parsedDomain.quorumSatisfied).toBe(false);
    expect(parsedDomain.degradedFallback).toBe(true);
    expect(parsedDomain.lamportClock).toBe(1);

    const sseRes = await handlers.GET(
      new Request(`${ROUTE_URL}?stream=sse`, {
        method: "GET",
        headers: {
          "x-api-key": ADMIN_API_KEY,
          Accept: "text/event-stream",
        },
      })
    );
    expect(sseRes.status).toBe(200);
    expect(sseRes.headers.get("Content-Type")).toContain("text/event-stream");
    expect(sseRes.headers.get("Cache-Control")).toBe("no-store");

    const sseText = await sseRes.text();
    expect(sseText).toContain("event: progress");
    expect(sseText).toContain("degraded-fallback");
    expect(sseText).toContain("event: snapshot");
    expect(sseText).toContain(createBody.data.id);
  });

  it("enforces optimistic locking (200 on version match, 409 on stale version)", async () => {
    const { handlers, prisma } = createHarness();

    const createRes = await handlers.POST(
      new Request(ROUTE_URL, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-api-key": ADMIN_API_KEY,
        },
        body: JSON.stringify({
          panelName: "Executive Hiring Panel",
          hostIds: ["host-a", "host-b"],
          quorumRequired: 2,
        }),
      })
    );
    const created = (await createRes.json()) as { data: AlcalenStateRow };

    const okPatchRes = await handlers.PATCH(
      new Request(ROUTE_URL, {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          "x-api-key": ADMIN_API_KEY,
        },
        body: JSON.stringify({
          id: created.data.id,
          expectedVersion: 1,
          status: "LOCKED",
          lamportClock: 2,
        }),
      })
    );
    expect(okPatchRes.status).toBe(200);
    const patchedBody = (await okPatchRes.json()) as { data: AlcalenStateRow };
    expect(patchedBody.data.version).toBe(2);
    expect(patchedBody.data.status).toBe("LOCKED");

    const conflictPatchRes = await handlers.PATCH(
      new Request(ROUTE_URL, {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          "x-api-key": ADMIN_API_KEY,
        },
        body: JSON.stringify({
          id: created.data.id,
          expectedVersion: 1,
          status: "COMPLETED",
        }),
      })
    );
    expect(conflictPatchRes.status).toBe(409);
    const conflictBody = (await conflictPatchRes.json()) as { error: { code: string } };
    expect(conflictBody.error.code).toBe("VERSION_CONFLICT");
    expect(prisma.alcalenCoreF03State.updateMany).toHaveBeenCalledTimes(1);
  });

  it("soft-deletes record (200) without refunding or mutating the immutable usage ledger", async () => {
    const { handlers, prisma, usageRows } = createHarness();

    const createRes = await handlers.POST(
      new Request(ROUTE_URL, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-api-key": ADMIN_API_KEY,
        },
        body: JSON.stringify({
          panelName: "Soft Delete Panel",
          hostIds: ["host-1", "host-2"],
          quorumRequired: 2,
        }),
      })
    );
    const created = (await createRes.json()) as { data: AlcalenStateRow };
    expect(usageRows).toHaveLength(1);
    const unitsBeforeDelete = usageRows.reduce((sum, row) => sum + row.unitsConsumed, 0);

    const deleteRes = await handlers.DELETE(
      new Request(`${ROUTE_URL}?id=${created.data.id}`, {
        method: "DELETE",
        headers: { "x-api-key": ADMIN_API_KEY },
      })
    );
    expect(deleteRes.status).toBe(200);
    const deleteBody = (await deleteRes.json()) as { deleted: boolean; id: string };
    expect(deleteBody.deleted).toBe(true);
    expect(deleteBody.id).toBe(created.data.id);

    const unitsAfterDelete = usageRows.reduce((sum, row) => sum + row.unitsConsumed, 0);
    expect(usageRows).toHaveLength(2);
    expect(unitsAfterDelete).toBe(unitsBeforeDelete);
    expect(prisma.alcalenCoreF03State.deleteMany).not.toHaveBeenCalled();

    const getDeletedRes = await handlers.GET(
      new Request(`${ROUTE_URL}?id=${created.data.id}`, {
        method: "GET",
        headers: { "x-api-key": ADMIN_API_KEY },
      })
    );
    expect(getDeletedRes.status).toBe(404);
  });

  it("returns 429 with Retry-After on per-tenant rate limit exhaustion without affecting other tenants", async () => {
    const { handlers } = createHarness({ rateLimitCapacity: 2, rateLimitRefillPerSecond: 0.1 });

    const r1 = await handlers.GET(
      new Request(ROUTE_URL, { method: "GET", headers: { "x-api-key": ADMIN_API_KEY } })
    );
    const r2 = await handlers.GET(
      new Request(ROUTE_URL, { method: "GET", headers: { "x-api-key": ADMIN_API_KEY } })
    );
    const r3 = await handlers.GET(
      new Request(ROUTE_URL, { method: "GET", headers: { "x-api-key": ADMIN_API_KEY } })
    );

    expect(r1.status).toBe(200);
    expect(r2.status).toBe(200);
    expect(r3.status).toBe(429);
    expect(Number(r3.headers.get("Retry-After"))).toBeGreaterThanOrEqual(1);
    const rateBody = (await r3.json()) as { error: { code: string } };
    expect(rateBody.error.code).toBe("RATE_LIMITED");

    const otherTenantRes = await handlers.GET(
      new Request(ROUTE_URL, { method: "GET", headers: { "x-api-key": OTHER_TENANT_API_KEY } })
    );
    expect(otherTenantRes.status).toBe(200);
  });
});

it("rejects a session write without Origin before accepting its payload", async () => {
  const { handlers } = createHarness();
  const response = await handlers.POST(
    new Request(ROUTE_URL, {
      method: "POST",
      headers: { cookie: `alcalen.session-token=${VALID_SESSION_TOKEN}` },
      body: "{}",
    })
  );
  expect(response.status).toBe(403);
  expect((await response.json()).error.code).toBe("INVALID_ORIGIN");
});
