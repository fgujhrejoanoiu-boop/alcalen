import { describe, expect, it, vi } from "vitest";
import {
  type AlcalenRole,
  issueAlcalenBearerToken,
} from "../../apps/api/v2/src/modules/alcalen/alcalen-auth";
import { createDbAlcalenAuthResolver } from "../../apps/api/v2/src/modules/alcalen/alcalen-db-auth";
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
import {
  computeBackoffScheduleMs,
  createEmbeddableSdkPrismaRouteHandlers,
} from "./embeddable_sdk_prisma_repository";

const BASE_URL = "https://alcalen.test/api/v2/alcalen/embeddable-white-label-booking-sdk";
const SIGNING_SECRET = "alcalen-r18-f07-test-signing-secret-2026-prod";

function createStateDelegate(rows: AlcalenStateRow[]): AlcalenStateModelDelegate {
  return {
    create: vi.fn(async ({ data }) => {
      const now = new Date();
      const row: AlcalenStateRow = { ...data, deletedAt: null, createdAt: now, updatedAt: now };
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
        const cur = rows[idx];
        const next: AlcalenStateRow = {
          ...cur,
          status: update.status ?? cur.status,
          version: update.version ?? cur.version,
          payloadJson: update.payloadJson ?? cur.payloadJson,
          auditChecksum: update.auditChecksum ?? cur.auditChecksum,
          deletedAt: update.deletedAt !== undefined ? update.deletedAt : cur.deletedAt,
          updatedAt: now,
        };
        rows[idx] = next;
        return next;
      }
      const created: AlcalenStateRow = { ...create, deletedAt: null, createdAt: now, updatedAt: now };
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
    deleteMany: vi.fn(async () => ({ count: 0 })),
  };
}

function createTestHarness(options?: {
  rateLimiter?: TenantTokenBucketLimiter;
  circuitBreaker?: TenantCircuitBreaker;
}) {
  const rows: AlcalenStateRow[] = [];
  const ledgerRows: AlcalenUsageLedgerRow[] = [];
  const stateDelegate = createStateDelegate(rows);
  const usageLedgerDelegate: AlcalenUsageLedgerDelegate = {
    create: vi.fn(async ({ data }) => {
      const entry: AlcalenUsageLedgerRow = { ...data, createdAt: new Date() };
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

  const resolveAuth = createDbAlcalenAuthResolver({
    prisma: {
      apiKey: { findUnique: vi.fn(async () => null) },
      session: { findUnique: vi.fn(async () => null) },
      membership: { findFirst: vi.fn(async () => null) },
    },
    signingSecret: SIGNING_SECRET,
  });

  const handlers = createEmbeddableSdkPrismaRouteHandlers({
    prisma: {
      alcalenCoreF07State: stateDelegate,
      alcalenUsageLedger: usageLedgerDelegate,
    },
    resolveAuth,
    signingSecret: SIGNING_SECRET,
    circuitBreaker: options?.circuitBreaker,
    rateLimiter: options?.rateLimiter,
  });

  return { handlers, rows, ledgerRows, stateDelegate, usageLedgerDelegate };
}

function makeBearerHeaders(
  tenantId: string,
  roles: readonly AlcalenRole[],
  sub = "actor-f07-1",
  ttlSeconds = 300
): Record<string, string> {
  const iat = Math.floor(Date.now() / 1000);
  const token = issueAlcalenBearerToken({ sub, tenantId, roles, iat, exp: iat + ttlSeconds }, SIGNING_SECRET);
  return { authorization: `Bearer ${token}` };
}

function validPayload(
  overrides?: Partial<{
    brandSlug: string;
    allowedOrigins: string[];
    webhookUrl: string;
    retryMaxAttempts: number;
  }>
) {
  return {
    brandSlug: "meridian-health",
    allowedOrigins: ["https://book.meridian.example", "https://portal.meridian.example"],
    webhookUrl: "https://hooks.meridian.example/alcalen/sdk",
    retryMaxAttempts: 5,
    ...overrides,
  };
}

describe("R18-F07 Embeddable White-Label Booking SDK — Prisma 4-layer suite", () => {
  it("computes deterministic exponential backoff schedule [100, 200, 400, ...]", () => {
    expect(computeBackoffScheduleMs(1)).toEqual([100]);
    expect(computeBackoffScheduleMs(5)).toEqual([100, 200, 400, 800, 1600]);
  });

  it("enforces 401 spoofed/missing auth and 403 viewer/cross-tenant isolation", async () => {
    const { handlers, stateDelegate } = createTestHarness();

    const missingRes = await handlers.GET(new Request(BASE_URL));
    expect(missingRes.status).toBe(401);

    const spoofedRes = await handlers.POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-actor-roles": "admin",
          "x-actor-permissions": "all",
        },
        body: JSON.stringify(validPayload()),
      })
    );
    expect(spoofedRes.status).toBe(401);
    const spoofedBody = (await spoofedRes.json()) as { error: { code: string } };
    expect(spoofedBody.error.code).toBe("SPOOFED_IDENTITY_REJECTED");

    const viewerRes = await handlers.POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: {
          ...makeBearerHeaders("team-77", ["auditor"]),
          "content-type": "application/json",
        },
        body: JSON.stringify(validPayload()),
      })
    );
    expect(viewerRes.status).toBe(403);
    const viewerBody = (await viewerRes.json()) as { error: { code: string } };
    expect(viewerBody.error.code).toBe("FORBIDDEN_ROLE");

    const crossTenantHeaderRes = await handlers.GET(
      new Request(BASE_URL, {
        headers: {
          ...makeBearerHeaders("team-77", ["admin"]),
          "x-tenant-id": "team-999",
        },
      })
    );
    expect(crossTenantHeaderRes.status).toBe(403);
    const crossHeaderBody = (await crossTenantHeaderRes.json()) as { error: { code: string } };
    expect(crossHeaderBody.error.code).toBe("TENANT_HEADER_MISMATCH");

    const crossTenantQueryRes = await handlers.GET(
      new Request(`${BASE_URL}?tenantId=team-999`, {
        headers: makeBearerHeaders("team-77", ["admin"]),
      })
    );
    expect(crossTenantQueryRes.status).toBe(403);
    const crossQueryBody = (await crossTenantQueryRes.json()) as { error: { code: string } };
    expect(crossQueryBody.error.code).toBe("TENANT_MISMATCH");
    expect(stateDelegate.upsert).not.toHaveBeenCalled();
  });

  it("rejects invalid URLs, Zod schema violations, and malformed JSON with 400", async () => {
    const { handlers, stateDelegate } = createTestHarness();
    const adminHeaders = makeBearerHeaders("team-77", ["admin"]);

    const badWebhookRes = await handlers.POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: { ...adminHeaders, "content-type": "application/json" },
        body: JSON.stringify(validPayload({ webhookUrl: "not-a-valid-url" })),
      })
    );
    expect(badWebhookRes.status).toBe(400);
    const badWebhookBody = (await badWebhookRes.json()) as { error: { code: string } };
    expect(badWebhookBody.error.code).toBe("VALIDATION_ERROR");

    const badOriginRes = await handlers.POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: { ...adminHeaders, "content-type": "application/json" },
        body: JSON.stringify(validPayload({ allowedOrigins: ["invalid-origin"] })),
      })
    );
    expect(badOriginRes.status).toBe(400);

    const badRetriesRes = await handlers.POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: { ...adminHeaders, "content-type": "application/json" },
        body: JSON.stringify(validPayload({ retryMaxAttempts: 11 })),
      })
    );
    expect(badRetriesRes.status).toBe(400);

    const badJsonRes = await handlers.POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: { ...adminHeaders, "content-type": "application/json" },
        body: "{malformed-json",
      })
    );
    expect(badJsonRes.status).toBe(400);
    const badJsonBody = (await badJsonRes.json()) as { error: { code: string } };
    expect(badJsonBody.error.code).toBe("INVALID_JSON");
    expect(stateDelegate.upsert).not.toHaveBeenCalled();
  });

  it("creates 201 via live Prisma, deduplicates 200 on Idempotency-Key, and emits CloudEvent 1.0", async () => {
    const { handlers, stateDelegate, usageLedgerDelegate, ledgerRows } = createTestHarness();
    const adminHeaders = makeBearerHeaders("team-77", ["admin"]);

    const createRes = await handlers.POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: {
          ...adminHeaders,
          "content-type": "application/json",
          "idempotency-key": "idem-f07-create-1",
        },
        body: JSON.stringify(validPayload()),
      })
    );
    expect(createRes.status).toBe(201);
    expect(createRes.headers.get("Cache-Control")).toBe("no-store");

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
    expect(createBody.data.tenantId).toBe("team-77");
    expect(createBody.data.payloadJson).not.toContain(SIGNING_SECRET);

    const stored = JSON.parse(createBody.data.payloadJson) as {
      embedTokenHash: string;
      backoffScheduleMs: number[];
      degradedFallback: boolean;
      brandSlug: string;
    };
    expect(stored.brandSlug).toBe("meridian-health");
    expect(stored.embedTokenHash).toMatch(/^[a-f0-9]{64}$/);
    expect(stored.backoffScheduleMs).toEqual([100, 200, 400, 800, 1600]);
    expect(stored.degradedFallback).toBe(false);

    expect(createBody.event.specversion).toBe("1.0");
    expect(createBody.event.type).toBe("com.meridian.r18.embeddable_white_label_booking_sdk.v1");
    expect(createBody.event.source).toBe("/api/v2/alcalen/embeddable-white-label-booking-sdk");
    expect(createBody.event.tenantid).toBe("team-77");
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

    const dupRes = await handlers.POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: {
          ...adminHeaders,
          "content-type": "application/json",
          "idempotency-key": "idem-f07-create-1",
        },
        body: JSON.stringify(validPayload()),
      })
    );
    expect(dupRes.status).toBe(200);
    const dupBody = (await dupRes.json()) as { data: AlcalenStateRow; deduplicated: boolean };
    expect(dupBody.deduplicated).toBe(true);
    expect(dupBody.data.id).toBe(createBody.data.id);
    expect(stateDelegate.upsert).toHaveBeenCalledTimes(1);
    expect(ledgerRows).toHaveLength(1);
  });

  it("streams 200 SSE progress and snapshot frames", async () => {
    const { handlers } = createTestHarness();
    const adminHeaders = makeBearerHeaders("team-77", ["admin"]);

    await handlers.POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: {
          ...adminHeaders,
          "content-type": "application/json",
          "idempotency-key": "idem-f07-sse-1",
        },
        body: JSON.stringify(validPayload({ brandSlug: "sse-brand" })),
      })
    );

    const sseRes = await handlers.GET(
      new Request(`${BASE_URL}?stream=sse`, {
        headers: { ...adminHeaders, accept: "text/event-stream" },
      })
    );
    expect(sseRes.status).toBe(200);
    expect(sseRes.headers.get("Content-Type")).toContain("text/event-stream");
    const sseText = await sseRes.text();
    expect(sseText).toContain("event: progress");
    expect(sseText).toContain("event: snapshot");
    expect(sseText).toContain("R18-F07");
    expect(sseText).toContain("sse-brand");
  });

  it("handles optimistic lock PATCH 200, 409 conflict, and 200 DELETE preserving immutable ledger", async () => {
    const { handlers, ledgerRows, stateDelegate } = createTestHarness();
    const adminHeaders = makeBearerHeaders("team-77", ["admin"]);

    const createRes = await handlers.POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: {
          ...adminHeaders,
          "content-type": "application/json",
          "idempotency-key": "idem-f07-lock-1",
        },
        body: JSON.stringify(validPayload()),
      })
    );
    const created = (await createRes.json()) as { data: AlcalenStateRow };

    const patchOkRes = await handlers.PATCH(
      new Request(BASE_URL, {
        method: "PATCH",
        headers: { ...adminHeaders, "content-type": "application/json" },
        body: JSON.stringify({ id: created.data.id, expectedVersion: 1, status: "SUSPENDED" }),
      })
    );
    expect(patchOkRes.status).toBe(200);
    const patched = (await patchOkRes.json()) as { data: AlcalenStateRow };
    expect(patched.data.version).toBe(2);
    expect(patched.data.status).toBe("SUSPENDED");

    const conflictRes = await handlers.PATCH(
      new Request(BASE_URL, {
        method: "PATCH",
        headers: { ...adminHeaders, "content-type": "application/json" },
        body: JSON.stringify({ id: created.data.id, expectedVersion: 1, status: "REVOKED" }),
      })
    );
    expect(conflictRes.status).toBe(409);
    const conflictBody = (await conflictRes.json()) as { error: { code: string } };
    expect(conflictBody.error.code).toBe("VERSION_CONFLICT");

    const ledgerCountBeforeDelete = ledgerRows.length;
    const delRes = await handlers.DELETE(
      new Request(`${BASE_URL}?id=${encodeURIComponent(created.data.id)}`, {
        method: "DELETE",
        headers: adminHeaders,
      })
    );
    expect(delRes.status).toBe(200);
    expect(stateDelegate.updateMany).toHaveBeenCalledTimes(2);
    expect(ledgerRows).toHaveLength(ledgerCountBeforeDelete + 1);

    const afterDeleteRes = await handlers.GET(
      new Request(`${BASE_URL}?id=${encodeURIComponent(created.data.id)}`, {
        headers: adminHeaders,
      })
    );
    expect(afterDeleteRes.status).toBe(404);
  });

  it("enforces 429 rate limit and sets degradedFallback when circuit breaker is open", async () => {
    const circuitBreaker = new TenantCircuitBreaker(5, 30_000, 30_000);
    circuitBreaker.forceOpen("team-77", 60_000);

    const { handlers } = createTestHarness({
      circuitBreaker,
      rateLimiter: new TenantTokenBucketLimiter(2, 0.01),
    });
    const adminHeaders = makeBearerHeaders("team-77", ["admin"]);

    const degradedRes = await handlers.POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: {
          ...adminHeaders,
          "content-type": "application/json",
          "idempotency-key": "idem-f07-degraded-1",
        },
        body: JSON.stringify(validPayload()),
      })
    );
    expect(degradedRes.status).toBe(201);
    const degradedBody = (await degradedRes.json()) as { data: AlcalenStateRow; degraded: boolean };
    expect(degradedBody.degraded).toBe(true);
    expect(degradedBody.data.status).toBe("DEGRADED_FALLBACK");
    const parsed = JSON.parse(degradedBody.data.payloadJson) as { degradedFallback: boolean };
    expect(parsed.degradedFallback).toBe(true);

    const secondRes = await handlers.GET(new Request(BASE_URL, { headers: adminHeaders }));
    expect(secondRes.status).toBe(200);

    const limitedRes = await handlers.GET(new Request(BASE_URL, { headers: adminHeaders }));
    expect(limitedRes.status).toBe(429);
    expect(Number(limitedRes.headers.get("retry-after"))).toBeGreaterThanOrEqual(1);
    const limitedBody = (await limitedRes.json()) as { error: { code: string } };
    expect(limitedBody.error.code).toBe("RATE_LIMITED");
  });
});
