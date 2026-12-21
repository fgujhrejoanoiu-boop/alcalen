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
  createR07TelemetryPrismaRouteHandlers,
  evaluateAdaptiveSampling,
} from "./r07_telemetry_prisma_repository";

const SECRET = "alcalen-f11-telemetry-signing-secret-key-2026-prod";
const BASE_URL = "https://alcalen.local/api/v2/alcalen/r07-telemetry-error-usage-metering-hook";

function createTelemetryPrismaHarness() {
  const rows: AlcalenStateRow[] = [];
  const ledger: AlcalenUsageLedgerRow[] = [];
  const model: AlcalenStateModelDelegate = {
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
      const row: AlcalenStateRow = {
        ...create,
        deletedAt: null,
        createdAt: new Date(),
        updatedAt: new Date(),
      };
      rows.push(row);
      return row;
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
        (r) => r.tenantId === where.tenantId && (where.deletedAt === undefined || r.deletedAt === null)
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
    findMany: vi.fn(async () => ledger),
  };
  return { model, usageLedger, rows, ledger };
}

function authHeaders(tenantId: string, roles: ("admin" | "operator" | "auditor" | "member")[]) {
  const nowSec = Math.floor(Date.now() / 1000);
  return {
    authorization: `Bearer ${issueAlcalenBearerToken(
      { sub: `user-${tenantId}`, tenantId, roles, iat: nowSec, exp: nowSec + 300 },
      SECRET
    )}`,
  };
}

function buildHandlers() {
  const harness = createTelemetryPrismaHarness();
  const resolveAuth = createDbAlcalenAuthResolver({
    prisma: {
      apiKey: { findUnique: vi.fn(async () => null) },
      session: { findUnique: vi.fn(async () => null) },
      membership: { findFirst: vi.fn(async () => null) },
    },
    signingSecret: SECRET,
  });
  const handlers = createR07TelemetryPrismaRouteHandlers({
    prisma: {
      alcalenTelemetrySloWindowF11: harness.model,
      alcalenUsageLedger: harness.usageLedger,
    },
    resolveAuth,
    signingSecret: SECRET,
    circuitBreaker: new TenantCircuitBreaker(),
    rateLimiter: new TenantTokenBucketLimiter(50, 10),
  });
  return { handlers, ...harness };
}

describe("R18-F11 R07 Telemetry, Error & Usage Metering Hook — Live Prisma & Route Suite", () => {
  it("preserves 100% of error, high-latency, and cost-anomaly traces while enforcing CPU SLA", () => {
    const errorTrace = evaluateAdaptiveSampling(
      {
        serviceName: "booking-engine",
        traceId: "trace-err-0001",
        spanCount: 12,
        errorRatePct: 2.5,
        hasErrorSpan: true,
        p95LatencyMs: 80,
        sloLatencyThresholdMs: 250,
        costAnomalyMultiplier: 1,
        headSampleRate: 0.01,
        meteringUnits: 5,
      },
      "org-1",
      SECRET
    );
    expect(errorTrace.samplingDecision).toBe("PRESERVE_ERROR_OR_ANOMALY");
    expect(errorTrace.retained).toBe(true);
    expect(errorTrace.effectiveSampleRate).toBe(1);
    expect(errorTrace.slaCompliant).toBe(true);
    expect(errorTrace.cpuOverheadPct).toBeLessThan(1.5);

    const highLatencyTrace = evaluateAdaptiveSampling(
      {
        serviceName: "calendar-sync",
        traceId: "trace-lat-0002",
        spanCount: 8,
        errorRatePct: 0,
        hasErrorSpan: false,
        p95LatencyMs: 420,
        sloLatencyThresholdMs: 250,
        costAnomalyMultiplier: 1,
        headSampleRate: 0.01,
        meteringUnits: 3,
      },
      "org-1",
      SECRET
    );
    expect(highLatencyTrace.samplingDecision).toBe("PRESERVE_ERROR_OR_ANOMALY");
    expect(highLatencyTrace.preserveReasons).toContain("HIGH_LATENCY_SLO_BREACH");

    const costAnomalyTrace = evaluateAdaptiveSampling(
      {
        serviceName: "ai-router",
        traceId: "trace-cost-0003",
        spanCount: 15,
        errorRatePct: 0,
        hasErrorSpan: false,
        p95LatencyMs: 90,
        sloLatencyThresholdMs: 250,
        costAnomalyMultiplier: 2.1,
        headSampleRate: 0.01,
        meteringUnits: 12,
      },
      "org-1",
      SECRET
    );
    expect(costAnomalyTrace.samplingDecision).toBe("PRESERVE_ERROR_OR_ANOMALY");
    expect(costAnomalyTrace.preserveReasons).toContain("COST_ANOMALY");

    const normalSampled = evaluateAdaptiveSampling(
      {
        serviceName: "web-api",
        traceId: "trace-norm-0004",
        spanCount: 4,
        errorRatePct: 0,
        hasErrorSpan: false,
        p95LatencyMs: 45,
        sloLatencyThresholdMs: 250,
        costAnomalyMultiplier: 1,
        headSampleRate: 1,
        meteringUnits: 1,
      },
      "org-1",
      SECRET
    );
    expect(normalSampled.samplingDecision).toBe("HEAD_SAMPLED");
    expect(normalSampled.retained).toBe(true);
  });

  it("handles POST/GET/PATCH/DELETE lifecycle, idempotency, 409 lock conflict, and immutable ledger", async () => {
    const { handlers, ledger } = buildHandlers();
    const headers = authHeaders("org-11", ["admin"]);
    const errorPayload = {
      serviceName: "otel-collector",
      traceId: "trace-f11-error-1001",
      spanCount: 18,
      errorRatePct: 4.2,
      hasErrorSpan: true,
      p95LatencyMs: 120,
      sloLatencyThresholdMs: 250,
      costAnomalyMultiplier: 1.75,
      headSampleRate: 0.05,
      meteringUnits: 10,
      telemetryDag: {
        nodes: ["ingest", "tail-sampler", "meter-sink"],
        edges: [
          { from: "ingest", to: "tail-sampler" },
          { from: "tail-sampler", to: "meter-sink" },
        ],
      },
    };

    const created = await handlers.handlePost(
      new Request(BASE_URL, {
        method: "POST",
        headers: { ...headers, "content-type": "application/json", "idempotency-key": "f11-idem-1" },
        body: JSON.stringify(errorPayload),
      })
    );
    expect(created.status).toBe(201);
    const createdJson = await created.json();
    expect(createdJson.event.type).toBe("com.meridian.r18.r07_telemetry_error_usage_metering_hook.v1");
    const savedPayload = JSON.parse(createdJson.data.payloadJson);
    expect(savedPayload.contractVersion).toBe("contracts.telemetry.otel.v1");
    expect(savedPayload.samplingDecision).toBe("PRESERVE_ERROR_OR_ANOMALY");
    expect(savedPayload.slaCompliant).toBe(true);
    expect(ledger.length).toBe(1);

    const dup = await handlers.handlePost(
      new Request(BASE_URL, {
        method: "POST",
        headers: { ...headers, "content-type": "application/json", "idempotency-key": "f11-idem-1" },
        body: JSON.stringify(errorPayload),
      })
    );
    expect(dup.status).toBe(200);
    expect((await dup.json()).deduplicated).toBe(true);
    expect(ledger.length).toBe(1);

    const fetched = await handlers.handleGet(
      new Request(`${BASE_URL}?id=${createdJson.data.id}`, { headers })
    );
    expect(fetched.status).toBe(200);
    expect((await fetched.json()).data.id).toBe(createdJson.data.id);

    const updated = await handlers.handlePatch(
      new Request(BASE_URL, {
        method: "PATCH",
        headers: { ...headers, "content-type": "application/json" },
        body: JSON.stringify({
          id: createdJson.data.id,
          expectedVersion: 1,
          status: "PAUSED",
          headSampleRate: 0.25,
        }),
      })
    );
    expect(updated.status).toBe(200);
    expect((await updated.json()).data.version).toBe(2);
    expect(ledger.length).toBe(2);

    const conflict = await handlers.handlePatch(
      new Request(BASE_URL, {
        method: "PATCH",
        headers: { ...headers, "content-type": "application/json" },
        body: JSON.stringify({
          id: createdJson.data.id,
          expectedVersion: 1,
          status: "ACTIVE",
        }),
      })
    );
    expect(conflict.status).toBe(409);

    const deleted = await handlers.handleDelete(
      new Request(`${BASE_URL}?id=${createdJson.data.id}`, { method: "DELETE", headers })
    );
    expect(deleted.status).toBe(200);
    expect((await deleted.json()).deleted).toBe(true);
    expect(ledger.length).toBe(3);

    const afterDelete = await handlers.handleGet(
      new Request(`${BASE_URL}?id=${createdJson.data.id}`, { headers })
    );
    expect(afterDelete.status).toBe(404);
  });

  it("enforces fail-closed 401/403, cross-tenant IDOR isolation, 400 DAG cycle rejection, and SSE", async () => {
    const { handlers } = buildHandlers();
    const tenantA = authHeaders("tenant-alpha", ["admin"]);
    const tenantB = authHeaders("tenant-beta", ["admin"]);
    const auditorA = authHeaders("tenant-alpha", ["auditor"]);

    const unauth = await handlers.handleGet(new Request(BASE_URL));
    expect(unauth.status).toBe(401);

    const forbiddenWrite = await handlers.handlePost(
      new Request(BASE_URL, {
        method: "POST",
        headers: { ...auditorA, "content-type": "application/json" },
        body: JSON.stringify({
          serviceName: "billing-meter",
          traceId: "trace-forbid-01",
          p95LatencyMs: 50,
        }),
      })
    );
    expect(forbiddenWrite.status).toBe(403);

    const cyclic = await handlers.handlePost(
      new Request(BASE_URL, {
        method: "POST",
        headers: { ...tenantA, "content-type": "application/json" },
        body: JSON.stringify({
          serviceName: "otel-pipeline",
          traceId: "trace-cycle-001",
          p95LatencyMs: 60,
          telemetryDag: {
            nodes: ["span-a", "span-b"],
            edges: [
              { from: "span-a", to: "span-b" },
              { from: "span-b", to: "span-a" },
            ],
          },
        }),
      })
    );
    expect(cyclic.status).toBe(400);
    expect((await cyclic.json()).error.code).toBe("DAG_CYCLE_DETECTED");

    const createdA = await handlers.handlePost(
      new Request(BASE_URL, {
        method: "POST",
        headers: { ...tenantA, "content-type": "application/json", "idempotency-key": "tenant-a-trace" },
        body: JSON.stringify({
          serviceName: "billing-meter",
          traceId: "trace-alpha-001",
          p95LatencyMs: 310,
          sloLatencyThresholdMs: 250,
        }),
      })
    );
    expect(createdA.status).toBe(201);
    const idA = (await createdA.json()).data.id;

    const idorGet = await handlers.handleGet(new Request(`${BASE_URL}?id=${idA}`, { headers: tenantB }));
    expect(idorGet.status).toBe(404);

    const idorPatch = await handlers.handlePatch(
      new Request(BASE_URL, {
        method: "PATCH",
        headers: { ...tenantB, "content-type": "application/json" },
        body: JSON.stringify({ id: idA, expectedVersion: 1, status: "PAUSED" }),
      })
    );
    expect(idorPatch.status).toBe(404);

    const idorDelete = await handlers.handleDelete(
      new Request(`${BASE_URL}?id=${idA}`, { method: "DELETE", headers: tenantB })
    );
    expect(idorDelete.status).toBe(404);

    const sseRes = await handlers.handleGet(
      new Request(`${BASE_URL}?stream=sse`, {
        headers: { ...tenantA, accept: "text/event-stream" },
      })
    );
    expect(sseRes.status).toBe(200);
    expect(sseRes.headers.get("content-type")).toContain("text/event-stream");
    const sseText = await sseRes.text();
    expect(sseText).toContain("event: progress");
    expect(sseText).toContain("event: snapshot");
    expect(sseText).toContain("R18-F11");
  });
});
