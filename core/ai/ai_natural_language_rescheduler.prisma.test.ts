import { describe, expect, it, vi } from "vitest";
import { issueAlcalenBearerToken } from "../../apps/api/v2/src/modules/alcalen/alcalen-auth";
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
} from "../../apps/api/v2/src/modules/alcalen/alcalen-resilience";
import {
  createAiReschedulerPrismaRouteHandlers,
  rankCandidateSlotsByRrf,
} from "./ai_rescheduler_prisma_repository";

const SECRET = "alcalen-f06-rescheduler-signing-secret-2026";
const ROUTE_URL = "https://alcalen.local/api/v2/alcalen/ai-natural-language-rescheduler";

function createStateModelDelegate(rows: AlcalenStateRow[]): AlcalenStateModelDelegate {
  return {
    create: vi.fn(async ({ data }) => {
      const row: AlcalenStateRow = { ...data, deletedAt: null, createdAt: new Date(), updatedAt: new Date() };
      rows.push(row);
      return row;
    }),
    upsert: vi.fn(async ({ where, create, update }) => {
      const idx = rows.findIndex(
        (r) =>
          r.tenantId === where.tenantId_idempotencyKey.tenantId &&
          r.idempotencyKey === where.tenantId_idempotencyKey.idempotencyKey
      );
      if (idx >= 0) {
        const cur = rows[idx];
        const next: AlcalenStateRow = {
          ...cur,
          status: update.status ?? cur.status,
          version: update.version ?? cur.version,
          payloadJson: update.payloadJson ?? cur.payloadJson,
          auditChecksum: update.auditChecksum ?? cur.auditChecksum,
          deletedAt: update.deletedAt !== undefined ? update.deletedAt : cur.deletedAt,
          updatedAt: new Date(),
        };
        rows[idx] = next;
        return next;
      }
      const created: AlcalenStateRow = {
        ...create,
        deletedAt: null,
        createdAt: new Date(),
        updatedAt: new Date(),
      };
      rows.push(created);
      return created;
    }),
    findFirst: vi.fn(
      async ({ where }) =>
        rows.find(
          (r) =>
            r.tenantId === where.tenantId &&
            (where.id === undefined || r.id === where.id) &&
            (where.deletedAt === undefined || r.deletedAt === null)
        ) ?? null
    ),
    findUnique: vi.fn(async ({ where }) => {
      if ("id" in where) return rows.find((r) => r.id === where.id) ?? null;
      return (
        rows.find(
          (r) =>
            r.tenantId === where.tenantId_idempotencyKey.tenantId &&
            r.idempotencyKey === where.tenantId_idempotencyKey.idempotencyKey
        ) ?? null
      );
    }),
    findMany: vi.fn(async ({ where }) =>
      rows.filter(
        (r) =>
          r.tenantId === where.tenantId &&
          (where.status === undefined || r.status === where.status) &&
          (where.deletedAt === undefined || r.deletedAt === null)
      )
    ),
    updateMany: vi.fn(async ({ where, data }) => {
      let count = 0;
      for (const r of rows) {
        if (
          r.id === where.id &&
          r.tenantId === where.tenantId &&
          (where.version === undefined || r.version === where.version) &&
          (where.deletedAt === undefined || r.deletedAt === null)
        ) {
          if (data.status !== undefined) r.status = data.status;
          if (data.version !== undefined) r.version = data.version;
          if (data.payloadJson !== undefined) r.payloadJson = data.payloadJson;
          if (data.auditChecksum !== undefined) r.auditChecksum = data.auditChecksum;
          if (data.deletedAt !== undefined) r.deletedAt = data.deletedAt;
          r.updatedAt = new Date();
          count += 1;
        }
      }
      return { count };
    }),
    deleteMany: vi.fn(async () => ({ count: 0 })),
  };
}

function createReschedulerHarness(rateLimiter?: TenantTokenBucketLimiter) {
  const rows: AlcalenStateRow[] = [];
  const ledger: AlcalenUsageLedgerRow[] = [];
  const model = createStateModelDelegate(rows);
  const usageLedger: AlcalenUsageLedgerDelegate = {
    create: vi.fn(async ({ data }) => {
      const row: AlcalenUsageLedgerRow = { ...data, createdAt: new Date() };
      ledger.push(row);
      return row;
    }),
    findMany: vi.fn(async ({ where }) => ledger.filter((l) => l.tenantId === where.tenantId)),
  };
  const resolveAuth = createDbAlcalenAuthResolver({
    prisma: {
      apiKey: { findUnique: vi.fn(async () => null) },
      session: { findUnique: vi.fn(async () => null) },
      membership: { findFirst: vi.fn(async () => null) },
    },
    signingSecret: SECRET,
  });
  const circuitBreaker = new TenantCircuitBreaker();
  const handlers = createAiReschedulerPrismaRouteHandlers({
    prisma: { alcalenCoreF06State: model, alcalenUsageLedger: usageLedger },
    resolveAuth,
    signingSecret: SECRET,
    circuitBreaker,
    rateLimiter: rateLimiter ?? new TenantTokenBucketLimiter(20, 5),
  });
  return { handlers, model, usageLedger, rows, ledger, circuitBreaker };
}

function makeAuthHeader(tenantId: string, roles: ("admin" | "operator" | "member" | "auditor")[]) {
  const nowSec = Math.floor(Date.now() / 1000);
  const token = issueAlcalenBearerToken(
    { sub: "user-f06", tenantId, roles, iat: nowSec, exp: nowSec + 300 },
    SECRET
  );
  return { authorization: `Bearer ${token}` };
}

const VALID_BODY = {
  bookingUid: "bk_98765",
  naturalLanguagePrompt: "Move my Tuesday demo to Wednesday afternoon after 2pm",
  timezone: "America/New_York",
  candidateSlots: [
    { slotIso: "2027-02-10T19:00:00.000Z", lexicalRank: 3, semanticRank: 4 },
    { slotIso: "2027-02-10T20:00:00.000Z", lexicalRank: 1, semanticRank: 1 },
    { slotIso: "2027-02-10T21:00:00.000Z", lexicalRank: 2, semanticRank: 2 },
  ],
  queryNodes: ["parse", "retrieve", "rank"],
  queryEdges: [
    { from: "parse", to: "retrieve" },
    { from: "retrieve", to: "rank" },
  ],
};

describe("R18-F06 AI Natural-Language Rescheduler — Live Prisma & Route Suite", () => {
  it("ranks candidate slots with Reciprocal Rank Fusion (k=60) and selects highest combined score", () => {
    const result = rankCandidateSlotsByRrf([
      { slotIso: "2027-02-10T18:00:00.000Z", lexicalRank: 5, semanticRank: 2 },
      { slotIso: "2027-02-10T19:00:00.000Z", lexicalRank: 1, semanticRank: 1 },
    ]);
    expect(result.bestSlotIso).toBe("2027-02-10T19:00:00.000Z");
    expect(result.bestRrfScore).toBeCloseTo(1 / 61 + 1 / 61, 6);
  });

  it("refuses to issue a team proposal without the transactional availability service", async () => {
    const { handlers, model, ledger } = createReschedulerHarness();
    const response = await handlers.POST(
      new Request(ROUTE_URL, {
        method: "POST",
        headers: {
          ...makeAuthHeader("team-42", ["admin"]),
          "content-type": "application/json",
          "idempotency-key": "check-team",
        },
        body: JSON.stringify(VALID_BODY),
      })
    );
    expect(response.status).toBe(503);
    expect(model.upsert).not.toHaveBeenCalled();
    expect(ledger).toHaveLength(0);
  });
  it("handles 201 create, 200 Idempotency-Key dedup, CloudEvents 1.0, and SHA-256 queryDigest", async () => {
    const { handlers, model, ledger } = createReschedulerHarness();
    const authHeaders = makeAuthHeader("org-42", ["admin"]);

    const res1 = await handlers.POST(
      new Request(ROUTE_URL, {
        method: "POST",
        headers: { ...authHeaders, "content-type": "application/json", "idempotency-key": "idem-f06-1" },
        body: JSON.stringify(VALID_BODY),
      })
    );
    expect(res1.status).toBe(201);
    expect(res1.headers.get("Cache-Control")).toBe("no-store");
    const json1 = await res1.json();
    expect(json1.deduplicated).toBe(false);
    expect(json1.event.specversion).toBe("1.0");
    expect(json1.event.type).toBe("com.meridian.r18.ai_natural_language_rescheduler.v1");
    expect(json1.event.signature).toMatch(/^[a-f0-9]{64}$/);
    const payload = JSON.parse(json1.data.payloadJson);
    expect(payload.availabilityBasis).toBe("UNVERIFIED");
    expect(payload.bestSlotIso).toBe("2027-02-10T20:00:00.000Z");
    expect(payload.queryDigest).toMatch(/^[a-f0-9]{64}$/);
    expect(payload.degradedFallback).toBe(false);
    expect(model.upsert).toHaveBeenCalledTimes(1);
    expect(ledger.length).toBe(1);

    const resDup = await handlers.POST(
      new Request(ROUTE_URL, {
        method: "POST",
        headers: { ...authHeaders, "content-type": "application/json", "idempotency-key": "idem-f06-1" },
        body: JSON.stringify(VALID_BODY),
      })
    );
    expect(resDup.status).toBe(200);
    const jsonDup = await resDup.json();
    expect(jsonDup.deduplicated).toBe(true);
    expect(jsonDup.data.id).toBe(json1.data.id);
    expect(ledger.length).toBe(1);
  });

  it("streams SSE progress, enforces 409 optimistic lock conflict, and preserves immutable ledger on DELETE", async () => {
    const { handlers, ledger } = createReschedulerHarness();
    const authHeaders = makeAuthHeader("org-42", ["admin"]);

    const created = await handlers.POST(
      new Request(ROUTE_URL, {
        method: "POST",
        headers: { ...authHeaders, "content-type": "application/json", "idempotency-key": "idem-f06-2" },
        body: JSON.stringify(VALID_BODY),
      })
    );
    const createdJson = await created.json();

    const sseRes = await handlers.GET(new Request(`${ROUTE_URL}?stream=sse`, { headers: authHeaders }));
    expect(sseRes.status).toBe(200);
    expect(sseRes.headers.get("Content-Type")).toContain("text/event-stream");
    const sseText = await sseRes.text();
    expect(sseText).toContain("event: progress");
    expect(sseText).toContain("event: snapshot");

    const conflict = await handlers.PATCH(
      new Request(ROUTE_URL, {
        method: "PATCH",
        headers: { ...authHeaders, "content-type": "application/json" },
        body: JSON.stringify({ id: createdJson.data.id, expectedVersion: 99, status: "REJECTED" }),
      })
    );
    expect(conflict.status).toBe(409);

    const updated = await handlers.PATCH(
      new Request(ROUTE_URL, {
        method: "PATCH",
        headers: { ...authHeaders, "content-type": "application/json" },
        body: JSON.stringify({ id: createdJson.data.id, expectedVersion: 1, status: "REJECTED" }),
      })
    );
    expect(updated.status).toBe(200);
    expect(ledger.length).toBe(2);

    const deleted = await handlers.DELETE(
      new Request(`${ROUTE_URL}?id=${createdJson.data.id}`, { method: "DELETE", headers: authHeaders })
    );
    expect(deleted.status).toBe(200);
    expect(ledger.length).toBe(3);
  });

  it("rejects 401 spoofed headers, 403 viewer/cross-tenant, 400 Zod & cyclic DAG, and 429 rate limit", async () => {
    const { handlers } = createReschedulerHarness(new TenantTokenBucketLimiter(2, 0.01));

    const spoofed = await handlers.POST(
      new Request(ROUTE_URL, {
        method: "POST",
        headers: { "x-actor-roles": "admin", "content-type": "application/json" },
        body: JSON.stringify(VALID_BODY),
      })
    );
    expect(spoofed.status).toBe(401);

    const viewerWrite = await handlers.POST(
      new Request(ROUTE_URL, {
        method: "POST",
        headers: { ...makeAuthHeader("team-42", ["auditor"]), "content-type": "application/json" },
        body: JSON.stringify(VALID_BODY),
      })
    );
    expect(viewerWrite.status).toBe(403);

    const crossTenant = await handlers.GET(
      new Request(`${ROUTE_URL}?tenantId=team-42`, { headers: makeAuthHeader("team-99", ["admin"]) })
    );
    expect(crossTenant.status).toBe(403);

    const adminHeaders = makeAuthHeader("team-42", ["admin"]);
    const badZod = await handlers.POST(
      new Request(ROUTE_URL, {
        method: "POST",
        headers: { ...adminHeaders, "content-type": "application/json" },
        body: JSON.stringify({
          bookingUid: "x",
          naturalLanguagePrompt: "hi",
          timezone: "Z",
          candidateSlots: [],
        }),
      })
    );
    expect(badZod.status).toBe(400);

    const cyclicDag = await handlers.POST(
      new Request(ROUTE_URL, {
        method: "POST",
        headers: { ...adminHeaders, "content-type": "application/json" },
        body: JSON.stringify({
          ...VALID_BODY,
          queryNodes: ["n1", "n2"],
          queryEdges: [
            { from: "n1", to: "n2" },
            { from: "n2", to: "n1" },
          ],
        }),
      })
    );
    expect(cyclicDag.status).toBe(400);

    const throttled = await handlers.GET(new Request(ROUTE_URL, { headers: adminHeaders }));
    expect(throttled.status).toBe(429);
    expect(Number(throttled.headers.get("Retry-After"))).toBeGreaterThanOrEqual(1);
  });
});
