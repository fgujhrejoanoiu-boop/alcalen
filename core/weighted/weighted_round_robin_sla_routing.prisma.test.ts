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
import { createWeightedPrismaRouteHandlers, selectEligibleHost } from "./weighted_prisma_repository";

const SECRET = "alcalen-f01-test-signing-secret-key-2026-prod";

function createPrismaHarness() {
  const rows: AlcalenStateRow[] = [];
  const ledger: AlcalenUsageLedgerRow[] = [];

  const model: AlcalenStateModelDelegate = {
    create: vi.fn(async ({ data }) => {
      const row: AlcalenStateRow = {
        ...data,
        deletedAt: null,
        createdAt: new Date(),
        updatedAt: new Date(),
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
      if (idx >= 0) {
        const current = rows[idx];
        const next: AlcalenStateRow = {
          ...current,
          status: update.status ?? current.status,
          version: update.version ?? current.version,
          payloadJson: update.payloadJson ?? current.payloadJson,
          auditChecksum: update.auditChecksum ?? current.auditChecksum,
          deletedAt: update.deletedAt !== undefined ? update.deletedAt : current.deletedAt,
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
    findFirst: vi.fn(async ({ where }) => {
      return (
        rows.find(
          (r) =>
            r.tenantId === where.tenantId &&
            (where.id === undefined || r.id === where.id) &&
            (where.deletedAt === undefined || r.deletedAt === null)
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
    findMany: vi.fn(async ({ where }) => {
      return rows.filter(
        (r) =>
          r.tenantId === where.tenantId &&
          (where.status === undefined || r.status === where.status) &&
          (where.deletedAt === undefined || r.deletedAt === null)
      );
    }),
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

  const usageLedger: AlcalenUsageLedgerDelegate = {
    create: vi.fn(async ({ data }) => {
      const row: AlcalenUsageLedgerRow = { ...data, createdAt: new Date() };
      ledger.push(row);
      return row;
    }),
    findMany: vi.fn(async ({ where }) => ledger.filter((l) => l.tenantId === where.tenantId)),
  };

  return { model, usageLedger, rows, ledger };
}

function makeAuthHeader(tenantId: string, roles: ("admin" | "operator" | "auditor")[]) {
  const now = Date.now();
  const token = issueAlcalenBearerToken(
    {
      sub: "actor-1",
      tenantId,
      roles,
      iat: Math.floor(now / 1000),
      exp: Math.floor(now / 1000) + 300,
    },
    SECRET
  );
  return { authorization: `Bearer ${token}` };
}

describe("R18-F01 Weighted Round-Robin & SLA Routing — Live Prisma & Route Suite", () => {
  it("never short-circuits on cooled-down hosts and picks next eligible highest-score host", () => {
    const now = 50_000;
    const result = selectEligibleHost(
      [
        { hostId: "host-cool", weight: 90, slaResponseMs: 50, cooldownUntilMs: now + 10_000 },
        { hostId: "host-ready", weight: 30, slaResponseMs: 120 },
      ],
      180,
      now
    );
    expect(result.selectedHostId).toBe("host-ready");
    expect(result.cooledDownCount).toBe(1);
  });

  it("executes full CRUD, Idempotency-Key dedup, SSE, 409 conflict, and immutable usage ledger on DELETE", async () => {
    const { model, usageLedger, ledger } = createPrismaHarness();
    const resolveAuth = createDbAlcalenAuthResolver({
      prisma: {
        apiKey: { findUnique: vi.fn(async () => null) },
        session: { findUnique: vi.fn(async () => null) },
        membership: { findFirst: vi.fn(async () => null) },
      },
      signingSecret: SECRET,
    });
    const handlers = createWeightedPrismaRouteHandlers({
      prisma: { alcalenCoreF01State: model, alcalenUsageLedger: usageLedger },
      resolveAuth,
      signingSecret: SECRET,
      circuitBreaker: new TenantCircuitBreaker(),
      rateLimiter: new TenantTokenBucketLimiter(20, 5),
    });

    const authHeaders = makeAuthHeader("team-10", ["admin"]);
    const body = {
      poolName: "enterprise-inbound",
      hosts: [
        { hostId: "h1", weight: 5, slaResponseMs: 100 },
        { hostId: "h2", weight: 10, slaResponseMs: 110 },
      ],
      slaTargetMs: 180,
      pipelineNodes: ["intake", "score", "assign"],
      pipelineEdges: [
        { from: "intake", to: "score" },
        { from: "score", to: "assign" },
      ],
    };

    // Create 201
    const res1 = await handlers.POST(
      new Request("https://alcalen.local/api/v2/alcalen/weighted-round-robin-sla-routing", {
        method: "POST",
        headers: { ...authHeaders, "content-type": "application/json", "idempotency-key": "idem-f01-1" },
        body: JSON.stringify(body),
      })
    );
    expect(res1.status).toBe(201);
    expect(res1.headers.get("Cache-Control")).toBe("no-store");
    const json1 = await res1.json();
    expect(json1.deduplicated).toBe(false);
    expect(json1.event.type).toBe("com.meridian.r18.weighted_round_robin_sla_routing.v1");
    expect(model.upsert).toHaveBeenCalledTimes(1);
    expect(ledger.length).toBe(1);

    // Idempotent replay 200
    const resDup = await handlers.POST(
      new Request("https://alcalen.local/api/v2/alcalen/weighted-round-robin-sla-routing", {
        method: "POST",
        headers: { ...authHeaders, "content-type": "application/json", "idempotency-key": "idem-f01-1" },
        body: JSON.stringify(body),
      })
    );
    expect(resDup.status).toBe(200);
    const jsonDup = await resDup.json();
    expect(jsonDup.deduplicated).toBe(true);
    expect(ledger.length).toBe(1);

    // SSE stream
    const sseRes = await handlers.GET(
      new Request("https://alcalen.local/api/v2/alcalen/weighted?stream=sse", {
        headers: authHeaders,
      })
    );
    expect(sseRes.status).toBe(200);
    expect(sseRes.headers.get("Content-Type")).toContain("text/event-stream");
    const sseBody = await sseRes.text();
    expect(sseBody).toContain("event: progress");

    // Optimistic locking conflict 409
    const conflictRes = await handlers.PATCH(
      new Request("https://alcalen.local/api/v2/alcalen/weighted", {
        method: "PATCH",
        headers: { ...authHeaders, "content-type": "application/json" },
        body: JSON.stringify({ id: json1.data.id, expectedVersion: 99, status: "PAUSED" }),
      })
    );
    expect(conflictRes.status).toBe(409);

    // Soft DELETE leaves immutable usage ledger intact
    const delRes = await handlers.DELETE(
      new Request(`https://alcalen.local/api/v2/alcalen/weighted?id=${json1.data.id}`, {
        method: "DELETE",
        headers: authHeaders,
      })
    );
    expect(delRes.status).toBe(200);
    expect(ledger.length).toBe(2);
  });

  it("rejects cyclic DAGs (400), spoofed headers (401), viewer writes (403), and rate-limit bursts (429)", async () => {
    const { model, usageLedger } = createPrismaHarness();
    const resolveAuth = createDbAlcalenAuthResolver({
      prisma: {
        apiKey: { findUnique: vi.fn(async () => null) },
        session: { findUnique: vi.fn(async () => null) },
        membership: { findFirst: vi.fn(async () => null) },
      },
      signingSecret: SECRET,
    });
    const handlers = createWeightedPrismaRouteHandlers({
      prisma: { alcalenCoreF01State: model, alcalenUsageLedger: usageLedger },
      resolveAuth,
      signingSecret: SECRET,
      rateLimiter: new TenantTokenBucketLimiter(1, 0.01),
    });

    // 401 spoofed
    const spoofed = await handlers.POST(
      new Request("https://alcalen.local/api/v2/alcalen/weighted", {
        method: "POST",
        headers: { "x-actor-roles": "admin", "content-type": "application/json" },
        body: "{}",
      })
    );
    expect(spoofed.status).toBe(401);

    // 403 auditor write
    const viewer = await handlers.POST(
      new Request("https://alcalen.local/api/v2/alcalen/weighted", {
        method: "POST",
        headers: { ...makeAuthHeader("team-10", ["auditor"]), "content-type": "application/json" },
        body: "{}",
      })
    );
    expect(viewer.status).toBe(403);

    // 400 cyclic DAG
    const adminHeaders = makeAuthHeader("team-10", ["admin"]);
    const cyclic = await handlers.POST(
      new Request("https://alcalen.local/api/v2/alcalen/weighted", {
        method: "POST",
        headers: { ...adminHeaders, "content-type": "application/json" },
        body: JSON.stringify({
          poolName: "bad-dag",
          hosts: [{ hostId: "h1", weight: 1, slaResponseMs: 50 }],
          pipelineNodes: ["a", "b"],
          pipelineEdges: [
            { from: "a", to: "b" },
            { from: "b", to: "a" },
          ],
        }),
      })
    );
    expect(cyclic.status).toBe(400);

    // 429 rate limit on second request
    const throttled = await handlers.GET(
      new Request("https://alcalen.local/api/v2/alcalen/weighted", { headers: adminHeaders })
    );
    expect(throttled.status).toBe(429);
  });
});
