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
  TenantCircuitBreaker,
  TenantTokenBucketLimiter,
  verifyHmacSignature,
} from "../../apps/api/v2/src/modules/alcalen/alcalen-resilience";
import { createPaymentGatedPrismaRouteHandlers } from "./payment_gated_prisma_repository";

const BASE_URL = "https://alcalen.test/api/v2/alcalen/payment-gated-consultations-no-show";
const SIGNING_SECRET = "alcalen-r18-f04-test-signing-secret-2026";
const ADMIN_API_KEY = "alc_live_f04_admin_key_9876543210";
const MEMBER_API_KEY = "alc_live_f04_member_key_1234567890";
const EXPIRED_API_KEY = "alc_live_f04_expired_key_0000000000";

function createTestHarness(options?: {
  rateLimiter?: TenantTokenBucketLimiter;
  circuitBreaker?: TenantCircuitBreaker;
}) {
  const rows: AlcalenStateRow[] = [];
  const ledgerRows: AlcalenUsageLedgerRow[] = [];

  const stateDelegate: AlcalenStateModelDelegate = {
    create: vi.fn(async ({ data }) => {
      const now = new Date();
      const row: AlcalenStateRow = {
        ...data,
        deletedAt: null,
        createdAt: now,
        updatedAt: now,
      };
      rows.push(row);
      return row;
    }),
    upsert: vi.fn(async ({ where, create, update }) => {
      const idx = rows.findIndex(
        (r) =>
          r.tenantId === where.tenantId_idempotencyKey.tenantId &&
          r.idempotencyKey === where.tenantId_idempotencyKey.idempotencyKey
      );
      const now = new Date();
      if (idx >= 0) {
        const current = rows[idx];
        const next: AlcalenStateRow = {
          ...current,
          status: update.status ?? current.status,
          version: update.version ?? current.version,
          payloadJson: update.payloadJson ?? current.payloadJson,
          auditChecksum: update.auditChecksum ?? current.auditChecksum,
          deletedAt: update.deletedAt !== undefined ? update.deletedAt : current.deletedAt,
          updatedAt: now,
        };
        rows[idx] = next;
        return next;
      }
      const created: AlcalenStateRow = {
        ...create,
        deletedAt: null,
        createdAt: now,
        updatedAt: now,
      };
      rows.push(created);
      return created;
    }),
    findFirst: vi.fn(async ({ where }) => {
      return (
        rows.find(
          (r) =>
            r.tenantId === where.tenantId &&
            (where.id === undefined || r.id === where.id) &&
            (where.idempotencyKey === undefined || r.idempotencyKey === where.idempotencyKey) &&
            (where.deletedAt === undefined || r.deletedAt === where.deletedAt)
        ) ?? null
      );
    }),
    findUnique: vi.fn(async ({ where }) => {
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
    }),
    findMany: vi.fn(async ({ where, take }) => {
      const filtered = rows
        .filter(
          (r) =>
            r.tenantId === where.tenantId &&
            (where.status === undefined || r.status === where.status) &&
            (where.deletedAt === undefined || r.deletedAt === where.deletedAt)
        )
        .sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime());
      return take !== undefined ? filtered.slice(0, take) : filtered;
    }),
    updateMany: vi.fn(async ({ where, data }) => {
      let count = 0;
      const now = new Date();
      for (let i = 0; i < rows.length; i += 1) {
        const r = rows[i];
        const matches =
          r.id === where.id &&
          r.tenantId === where.tenantId &&
          (where.version === undefined || r.version === where.version) &&
          (where.deletedAt === undefined || r.deletedAt === where.deletedAt);
        if (matches) {
          rows[i] = {
            ...r,
            status: data.status ?? r.status,
            version: data.version ?? r.version,
            payloadJson: data.payloadJson ?? r.payloadJson,
            auditChecksum: data.auditChecksum ?? r.auditChecksum,
            deletedAt: data.deletedAt !== undefined ? data.deletedAt : r.deletedAt,
            updatedAt: now,
          };
          count += 1;
        }
      }
      return { count };
    }),
    deleteMany: vi.fn(async ({ where }) => {
      const before = rows.length;
      for (let i = rows.length - 1; i >= 0; i -= 1) {
        const r = rows[i];
        if (r.tenantId === where.tenantId && (where.id === undefined || r.id === where.id)) {
          rows.splice(i, 1);
        }
      }
      return { count: before - rows.length };
    }),
  };

  const usageLedgerDelegate: AlcalenUsageLedgerDelegate = {
    create: vi.fn(async ({ data }) => {
      const entry: AlcalenUsageLedgerRow = {
        ...data,
        createdAt: new Date(),
      };
      ledgerRows.push(entry);
      return entry;
    }),
    findMany: vi.fn(async ({ where, take }) => {
      const filtered = ledgerRows.filter(
        (e) =>
          e.tenantId === where.tenantId && (where.featureId === undefined || e.featureId === where.featureId)
      );
      return take !== undefined ? filtered.slice(0, take) : filtered;
    }),
  };

  const apiKeyRecords = new Map<string, PrismaApiKeyRecord>([
    [
      sha256Hex(ADMIN_API_KEY),
      {
        id: "key-admin-42",
        userId: 101,
        teamId: 42,
        hashedKey: sha256Hex(ADMIN_API_KEY),
        expiresAt: new Date(Date.now() + 3_600_000),
        user: {
          id: 101,
          teams: [{ teamId: 42, userId: 101, accepted: true, role: "ADMIN" }],
        },
      },
    ],
    [
      sha256Hex(MEMBER_API_KEY),
      {
        id: "key-member-42",
        userId: 202,
        teamId: 42,
        hashedKey: sha256Hex(MEMBER_API_KEY),
        expiresAt: new Date(Date.now() + 3_600_000),
        user: {
          id: 202,
          teams: [{ teamId: 42, userId: 202, accepted: true, role: "MEMBER" }],
        },
      },
    ],
    [
      sha256Hex(EXPIRED_API_KEY),
      {
        id: "key-expired-42",
        userId: 303,
        teamId: 42,
        hashedKey: sha256Hex(EXPIRED_API_KEY),
        expiresAt: new Date(Date.now() - 60_000),
        user: {
          id: 303,
          teams: [{ teamId: 42, userId: 303, accepted: true, role: "ADMIN" }],
        },
      },
    ],
  ]);

  const sessionRecords = new Map<string, PrismaSessionRecord>();
  const memberships: PrismaMembershipRecord[] = [];

  const authPrisma: AlcalenAuthPrismaClient = {
    apiKey: {
      findUnique: vi.fn(async ({ where }) => apiKeyRecords.get(where.hashedKey) ?? null),
      update: vi.fn(async () => ({ ok: true })),
    },
    session: {
      findUnique: vi.fn(async ({ where }) => sessionRecords.get(where.sessionToken) ?? null),
    },
    membership: {
      findFirst: vi.fn(
        async ({ where }) =>
          memberships.find(
            (m) => m.userId === where.userId && m.teamId === where.teamId && m.accepted === where.accepted
          ) ?? null
      ),
    },
  };

  const resolveAuth = createDbAlcalenAuthResolver({
    prisma: authPrisma,
    signingSecret: SIGNING_SECRET,
  });

  const handlers = createPaymentGatedPrismaRouteHandlers({
    paymentDb: { $queryRaw: vi.fn().mockResolvedValue([{ id: 1, lastEvent: null }]) },
    prisma: {
      alcalenCoreF04State: stateDelegate,
      alcalenUsageLedger: usageLedgerDelegate,
    },
    resolveAuth,
    signingSecret: SIGNING_SECRET,
    circuitBreaker: options?.circuitBreaker,
    rateLimiter: options?.rateLimiter,
  });

  return {
    handlers,
    rows,
    ledgerRows,
    stateDelegate,
    usageLedgerDelegate,
    authPrisma,
  };
}

describe("R18-F04 Payment-Gated Consultations & No-Show (Prisma 4-layer suite)", () => {
  it("enforces 401/403 fail-closed DB auth (missing, spoofed, expired, tenant mismatch, forbidden role)", async () => {
    const { handlers, authPrisma } = createTestHarness();

    const missingRes = await handlers.GET(new Request(BASE_URL));
    expect(missingRes.status).toBe(401);
    const missingBody = (await missingRes.json()) as { error: { code: string } };
    expect(missingBody.error.code).toBe("UNAUTHORIZED");

    const spoofedRes = await handlers.POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-actor-roles": "admin",
          "x-actor-permissions": "all",
        },
        body: JSON.stringify({
          bookingUid: "bk_spoof_001",
          amountCents: 15000,
          currency: "USD",
          noShowFeePercent: 50,
          stripePaymentIntentId: "pi_3SpoofTest123",
        }),
      })
    );
    expect(spoofedRes.status).toBe(401);
    const spoofedBody = (await spoofedRes.json()) as { error: { code: string } };
    expect(spoofedBody.error.code).toBe("SPOOFED_IDENTITY_REJECTED");

    const expiredRes = await handlers.GET(
      new Request(BASE_URL, {
        headers: { "x-api-key": EXPIRED_API_KEY },
      })
    );
    expect(expiredRes.status).toBe(401);
    const expiredBody = (await expiredRes.json()) as { error: { code: string } };
    expect(expiredBody.error.code).toBe("TOKEN_EXPIRED");

    const tenantMismatchRes = await handlers.GET(
      new Request(BASE_URL, {
        headers: {
          "x-api-key": ADMIN_API_KEY,
          "x-tenant-id": "team-999",
        },
      })
    );
    expect(tenantMismatchRes.status).toBe(403);
    const tenantMismatchBody = (await tenantMismatchRes.json()) as { error: { code: string } };
    expect(tenantMismatchBody.error.code).toBe("TENANT_HEADER_MISMATCH");

    const forbiddenRoleRes = await handlers.POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-api-key": MEMBER_API_KEY,
        },
        body: JSON.stringify({
          bookingUid: "bk_member_001",
          amountCents: 15000,
          currency: "USD",
          noShowFeePercent: 25,
          stripePaymentIntentId: "pi_3MemberBlocked1",
        }),
      })
    );
    expect(forbiddenRoleRes.status).toBe(403);
    const forbiddenRoleBody = (await forbiddenRoleRes.json()) as { error: { code: string } };
    expect(forbiddenRoleBody.error.code).toBe("FORBIDDEN_ROLE");
    expect(authPrisma.apiKey.findUnique).toHaveBeenCalledTimes(3);
  });

  it("rejects invalid payloads with 400 Zod validation (amountCents < 100, invalid currency, invalid JSON)", async () => {
    const { handlers, stateDelegate } = createTestHarness();

    const lowAmountRes = await handlers.POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-api-key": ADMIN_API_KEY,
        },
        body: JSON.stringify({
          bookingUid: "bk_low_001",
          amountCents: 99,
          currency: "USD",
          noShowFeePercent: 25,
          stripePaymentIntentId: "pi_3LowAmount01",
        }),
      })
    );
    expect(lowAmountRes.status).toBe(400);
    const lowAmountBody = (await lowAmountRes.json()) as { error: { code: string } };
    expect(lowAmountBody.error.code).toBe("VALIDATION_ERROR");

    const badCurrencyRes = await handlers.POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-api-key": ADMIN_API_KEY,
        },
        body: JSON.stringify({
          bookingUid: "bk_curr_001",
          amountCents: 5000,
          currency: "JPY",
          noShowFeePercent: 25,
          stripePaymentIntentId: "pi_3BadCurrency1",
        }),
      })
    );
    expect(badCurrencyRes.status).toBe(400);

    const invalidJsonRes = await handlers.POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-api-key": ADMIN_API_KEY,
        },
        body: "{not-valid-json",
      })
    );
    expect(invalidJsonRes.status).toBe(400);
    const invalidJsonBody = (await invalidJsonRes.json()) as { error: { code: string } };
    expect(invalidJsonBody.error.code).toBe("INVALID_JSON");
    expect(stateDelegate.upsert).not.toHaveBeenCalled();
  });

  it("creates 201 record via live Prisma delegate, deduplicates 200 on Idempotency-Key, and emits signed CloudEvent 1.0", async () => {
    const { handlers, stateDelegate, usageLedgerDelegate, ledgerRows } = createTestHarness();

    const payload = {
      bookingUid: "bk_consult_9001",
      amountCents: 25000,
      currency: "INR" as const,
      noShowFeePercent: 35,
      stripePaymentIntentId: "pi_3ConsultHold9001",
    };

    const createRes = await handlers.POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-api-key": ADMIN_API_KEY,
          "idempotency-key": "idem-f04-9001",
        },
        body: JSON.stringify(payload),
      })
    );

    expect(createRes.status).toBe(201);
    const createBody = (await createRes.json()) as {
      data: AlcalenStateRow;
      deduplicated: boolean;
      degraded: boolean;
      event: {
        specversion: string;
        id: string;
        source: string;
        type: string;
        subject: string;
        time: string;
        datacontenttype: string;
        tenantid: string;
        data: { recordId: string; deduplicated: boolean; degraded: boolean };
        signature: string;
      };
    };

    expect(createBody.deduplicated).toBe(false);
    expect(createBody.degraded).toBe(false);
    expect(createBody.data.tenantId).toBe("team-42");
    expect(createBody.data.version).toBe(1);

    const storedPayload = JSON.parse(createBody.data.payloadJson) as {
      noShowFeeCents: number;
      receiptHash: string;
      degradedFallback: boolean;
      bookingUid: string;
      currency: string;
    };
    expect(storedPayload.noShowFeeCents).toBe(8750);
    expect(storedPayload.receiptHash).toMatch(/^[a-f0-9]{64}$/);
    expect(storedPayload.degradedFallback).toBe(false);
    expect(storedPayload.bookingUid).toBe("bk_consult_9001");
    expect(storedPayload.currency).toBe("INR");

    expect(createBody.event.specversion).toBe("1.0");
    expect(createBody.event.type).toBe("com.meridian.r18.payment_gated_consultations_no_show.v1");
    expect(createBody.event.source).toBe("/api/v2/alcalen/payment-gated-consultations-no-show");
    expect(createBody.event.datacontenttype).toBe("application/json");
    expect(createBody.event.tenantid).toBe("team-42");

    const signedPayload = JSON.stringify({
      specversion: createBody.event.specversion,
      id: createBody.event.id,
      source: createBody.event.source,
      type: createBody.event.type,
      subject: createBody.event.subject,
      time: createBody.event.time,
      tenantid: createBody.event.tenantid,
      data: createBody.event.data,
    });
    expect(verifyHmacSignature(signedPayload, createBody.event.signature, SIGNING_SECRET)).toBe(true);

    expect(stateDelegate.findUnique).toHaveBeenCalledTimes(1);
    expect(stateDelegate.upsert).toHaveBeenCalledTimes(1);
    expect(usageLedgerDelegate.create).toHaveBeenCalledTimes(1);
    expect(ledgerRows).toHaveLength(1);

    const replayRes = await handlers.POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-api-key": ADMIN_API_KEY,
          "idempotency-key": "idem-f04-9001",
        },
        body: JSON.stringify(payload),
      })
    );

    expect(replayRes.status).toBe(200);
    const replayBody = (await replayRes.json()) as {
      data: AlcalenStateRow;
      deduplicated: boolean;
    };
    expect(replayBody.deduplicated).toBe(true);
    expect(replayBody.data.id).toBe(createBody.data.id);
    expect(stateDelegate.upsert).toHaveBeenCalledTimes(1);
    expect(usageLedgerDelegate.create).toHaveBeenCalledTimes(1);
  });

  it("streams 200 SSE progress and snapshot frames", async () => {
    const { handlers } = createTestHarness();

    await handlers.POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-api-key": ADMIN_API_KEY,
          "idempotency-key": "idem-f04-sse-1",
        },
        body: JSON.stringify({
          bookingUid: "bk_sse_001",
          amountCents: 12000,
          currency: "EUR",
          noShowFeePercent: 20,
          stripePaymentIntentId: "pi_3SseConsult001",
        }),
      })
    );

    const sseRes = await handlers.GET(
      new Request(`${BASE_URL}?stream=sse`, {
        headers: {
          "x-api-key": ADMIN_API_KEY,
          accept: "text/event-stream",
        },
      })
    );

    expect(sseRes.status).toBe(200);
    expect(sseRes.headers.get("content-type")).toContain("text/event-stream");
    expect(sseRes.headers.get("cache-control")).toBe("no-store");

    const streamText = await sseRes.text();
    expect(streamText).toContain("event: progress");
    expect(streamText).toContain("event: snapshot");
    expect(streamText).toContain("R18-F04");
    expect(streamText).toContain("bk_sse_001");
  });

  it("updates with optimistic locking and rejects stale version with 409 conflict", async () => {
    const { handlers, stateDelegate } = createTestHarness();

    const createRes = await handlers.POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-api-key": ADMIN_API_KEY,
          "idempotency-key": "idem-f04-lock-1",
        },
        body: JSON.stringify({
          bookingUid: "bk_lock_001",
          amountCents: 18000,
          currency: "GBP",
          noShowFeePercent: 50,
          stripePaymentIntentId: "pi_3LockConsult01",
        }),
      })
    );
    const created = (await createRes.json()) as { data: AlcalenStateRow };

    const okPatchRes = await handlers.PATCH(
      new Request(BASE_URL, {
        method: "PATCH",
        headers: {
          "content-type": "application/json",
          "x-api-key": ADMIN_API_KEY,
        },
        body: JSON.stringify({
          id: created.data.id,
          expectedVersion: 1,
          status: "ACTIVE",
        }),
      })
    );
    expect(okPatchRes.status).toBe(200);
    const patched = (await okPatchRes.json()) as { data: AlcalenStateRow };
    expect(patched.data.version).toBe(2);
    expect(patched.data.status).toBe("ACTIVE");
    expect(stateDelegate.updateMany).toHaveBeenCalledTimes(1);

    const conflictRes = await handlers.PATCH(
      new Request(BASE_URL, {
        method: "PATCH",
        headers: {
          "content-type": "application/json",
          "x-api-key": ADMIN_API_KEY,
        },
        body: JSON.stringify({
          id: created.data.id,
          expectedVersion: 1,
          status: "ACTIVE",
        }),
      })
    );
    expect(conflictRes.status).toBe(409);
    const conflictBody = (await conflictRes.json()) as { error: { code: string } };
    expect(conflictBody.error.code).toBe("VERSION_CONFLICT");
  });

  it("soft-deletes 200 without refunding or decrementing the immutable usage ledger", async () => {
    const { handlers, ledgerRows, stateDelegate } = createTestHarness();

    const createRes = await handlers.POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-api-key": ADMIN_API_KEY,
          "idempotency-key": "idem-f04-del-1",
        },
        body: JSON.stringify({
          bookingUid: "bk_delete_001",
          amountCents: 10000,
          currency: "USD",
          noShowFeePercent: 100,
          stripePaymentIntentId: "pi_3DeleteConsult1",
        }),
      })
    );
    const created = (await createRes.json()) as { data: AlcalenStateRow };
    expect(ledgerRows).toHaveLength(1);
    const consumedBeforeDelete = ledgerRows.reduce((sum, entry) => sum + entry.unitsConsumed, 0);

    const delRes = await handlers.DELETE(
      new Request(`${BASE_URL}?id=${encodeURIComponent(created.data.id)}`, {
        method: "DELETE",
        headers: { "x-api-key": ADMIN_API_KEY },
      })
    );
    expect(delRes.status).toBe(200);
    const delBody = (await delRes.json()) as { deleted: boolean; id: string };
    expect(delBody.deleted).toBe(true);
    expect(delBody.id).toBe(created.data.id);
    expect(stateDelegate.updateMany).toHaveBeenCalledTimes(1);

    const afterGetRes = await handlers.GET(
      new Request(`${BASE_URL}?id=${encodeURIComponent(created.data.id)}`, {
        headers: { "x-api-key": ADMIN_API_KEY },
      })
    );
    expect(afterGetRes.status).toBe(404);

    const consumedAfterDelete = ledgerRows.reduce((sum, entry) => sum + entry.unitsConsumed, 0);
    expect(ledgerRows).toHaveLength(2);
    expect(consumedAfterDelete).toBe(consumedBeforeDelete);
  });

  it("enforces 429 per-tenant rate limit and supports circuit-breaker degraded fallback", async () => {
    const circuitBreaker = new TenantCircuitBreaker(5, 30_000, 30_000);
    circuitBreaker.forceOpen("team-42", 60_000);

    const { handlers } = createTestHarness({
      circuitBreaker,
      rateLimiter: new TenantTokenBucketLimiter(2, 0.01),
    });

    const firstRes = await handlers.POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-api-key": ADMIN_API_KEY,
          "idempotency-key": "idem-f04-rl-1",
        },
        body: JSON.stringify({
          bookingUid: "bk_degraded_001",
          amountCents: 20000,
          currency: "USD",
          noShowFeePercent: 40,
          stripePaymentIntentId: "pi_3Degraded001",
        }),
      })
    );
    expect(firstRes.status).toBe(201);
    const firstBody = (await firstRes.json()) as { data: AlcalenStateRow; degraded: boolean };
    expect(firstBody.degraded).toBe(true);
    expect(firstBody.data.status).toBe("DEGRADED_FALLBACK");
    const degradedPayload = JSON.parse(firstBody.data.payloadJson) as { degradedFallback: boolean };
    expect(degradedPayload.degradedFallback).toBe(true);

    const secondRes = await handlers.GET(new Request(BASE_URL, { headers: { "x-api-key": ADMIN_API_KEY } }));
    expect(secondRes.status).toBe(200);

    const limitedRes = await handlers.GET(new Request(BASE_URL, { headers: { "x-api-key": ADMIN_API_KEY } }));
    expect(limitedRes.status).toBe(429);
    expect(Number(limitedRes.headers.get("retry-after"))).toBeGreaterThanOrEqual(1);
    const limitedBody = (await limitedRes.json()) as { error: { code: string } };
    expect(limitedBody.error.code).toBe("RATE_LIMITED");
  });
});
