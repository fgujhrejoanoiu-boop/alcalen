import { createHmac } from "node:crypto";
import { z } from "zod";
import type { AlcalenRole, GuardDecision } from "../../apps/api/v2/src/modules/alcalen/alcalen-auth";
import type { AlcalenBatch3PrismaClient } from "../../apps/api/v2/src/modules/alcalen/alcalen-prisma-types";
import type {
  TenantCircuitBreaker,
  TenantTokenBucketLimiter,
} from "../../apps/api/v2/src/modules/alcalen/alcalen-resilience";
import {
  createAlcalenFeatureRouteHandlers,
  PrismaAlcalenStateRepository,
} from "../../apps/api/v2/src/modules/alcalen/alcalen-route-handler";

const r07TelemetryDagSchema = z.object({
  nodes: z.array(z.string().min(1)),
  edges: z.array(z.object({ from: z.string().min(1), to: z.string().min(1) })),
});

const r07TelemetryCreateSchema = z.object({
  serviceName: z.string().min(2),
  traceId: z.string().min(8),
  spanCount: z.number().int().safe().min(1).default(1),
  errorRatePct: z.number().min(0).max(100).default(0),
  hasErrorSpan: z.boolean().default(false),
  p95LatencyMs: z.number().min(0),
  sloLatencyThresholdMs: z.number().positive().default(250),
  costAnomalyMultiplier: z.number().min(0).default(1),
  headSampleRate: z.number().min(0.01).max(1).default(0.1),
  meteringUnits: z.number().int().safe().min(0).default(1),
  idempotencyKey: z.string().min(4).optional(),
  telemetryDag: r07TelemetryDagSchema.optional(),
});

const r07TelemetryUpdateSchema = z.object({
  id: z.string().min(1),
  expectedVersion: z.number().int().min(1),
  status: z.enum(["ACTIVE", "PAUSED", "DEGRADED_FALLBACK"]).optional(),
  headSampleRate: z.number().min(0.01).max(1).optional(),
  sloLatencyThresholdMs: z.number().positive().optional(),
});

type R07TelemetryCreateInput = z.infer<typeof r07TelemetryCreateSchema>;
type R07TelemetryUpdateInput = z.infer<typeof r07TelemetryUpdateSchema>;
type SamplingDecision = "PRESERVE_ERROR_OR_ANOMALY" | "HEAD_SAMPLED" | "DROPPED_NORMAL";

interface AdaptiveSamplingResult {
  samplingDecision: SamplingDecision;
  retained: boolean;
  effectiveSampleRate: number;
  cpuOverheadPct: number;
  slaCompliant: boolean;
  preserveReasons: string[];
  traceDigest: string;
}

interface R07TelemetryPrismaDeps {
  prisma: Pick<AlcalenBatch3PrismaClient, "alcalenTelemetrySloWindowF11" | "alcalenUsageLedger">;
  resolveAuth: (req: {
    headers: Record<string, string | string[] | undefined>;
    requestedTenantId?: string;
    requiredRoles?: readonly AlcalenRole[];
  }) => Promise<GuardDecision>;
  signingSecret: string;
  circuitBreaker?: TenantCircuitBreaker;
  rateLimiter?: TenantTokenBucketLimiter;
}

const CPU_OVERHEAD_SLA_PCT = 1.5;
const COST_ANOMALY_THRESHOLD = 1.5;

function clampHeadSampleRate(rate: number): number {
  return Math.min(1, Math.max(0.01, rate));
}

function collectPreserveReasons(input: R07TelemetryCreateInput): string[] {
  const reasons: string[] = [];
  if (input.errorRatePct > 0 || input.hasErrorSpan) {
    reasons.push("ERROR_TRACE");
  }
  if (input.p95LatencyMs >= input.sloLatencyThresholdMs) {
    reasons.push("HIGH_LATENCY_SLO_BREACH");
  }
  if (input.costAnomalyMultiplier >= COST_ANOMALY_THRESHOLD) {
    reasons.push("COST_ANOMALY");
  }
  return reasons;
}

function evaluateAdaptiveSampling(
  input: R07TelemetryCreateInput,
  tenantId: string,
  signingSecret: string
): AdaptiveSamplingResult {
  const clampedRate = clampHeadSampleRate(input.headSampleRate);
  const preserveReasons = collectPreserveReasons(input);
  const traceDigest = createHmac("sha256", signingSecret)
    .update(JSON.stringify(["trace.sample.v1", tenantId, input.serviceName, input.traceId]))
    .digest("hex");

  let samplingDecision: SamplingDecision;
  let retained: boolean;
  let effectiveSampleRate: number;

  if (preserveReasons.length > 0) {
    samplingDecision = "PRESERVE_ERROR_OR_ANOMALY";
    retained = true;
    effectiveSampleRate = 1;
  } else {
    const sampleBucket = Number.parseInt(traceDigest.slice(0, 8), 16) / 0x100000000;
    const sampled = sampleBucket < clampedRate;
    samplingDecision = sampled ? "HEAD_SAMPLED" : "DROPPED_NORMAL";
    retained = sampled;
    effectiveSampleRate = clampedRate;
  }

  const cpuOverheadPct = Number((0.25 + effectiveSampleRate * 0.65 + input.spanCount * 0.0008).toFixed(4));
  const slaCompliant = cpuOverheadPct < CPU_OVERHEAD_SLA_PCT;

  return {
    samplingDecision,
    retained,
    effectiveSampleRate,
    cpuOverheadPct,
    slaCompliant,
    preserveReasons,
    traceDigest,
  };
}

function createR07TelemetryPrismaRouteHandlers(deps: R07TelemetryPrismaDeps) {
  class LifecycleRepository extends PrismaAlcalenStateRepository {
    override async updateWithOptimisticLock(
      params: Parameters<PrismaAlcalenStateRepository["updateWithOptimisticLock"]>[0]
    ) {
      const row = await this.findActiveById(params.tenantId, params.id);
      if (!row) return { updated: false, reason: "NOT_FOUND" } as const;
      const conflict = { updated: false, reason: "VERSION_CONFLICT" } as const;
      if (row.version !== params.expectedVersion) return conflict;
      const parsed = r07TelemetryCreateSchema.safeParse({
        ...JSON.parse(row.payloadJson),
        ...params.payload,
      });
      if (!parsed.success) return conflict;
      const sampling = evaluateAdaptiveSampling(parsed.data, params.tenantId, deps.signingSecret);
      return super.updateWithOptimisticLock({ ...params, payload: { ...params.payload, ...sampling } });
    }
  }
  const repository = new LifecycleRepository(
    "R18-F11",
    deps.prisma.alcalenTelemetrySloWindowF11,
    deps.prisma.alcalenUsageLedger
  );

  const handlers = createAlcalenFeatureRouteHandlers<R07TelemetryCreateInput, R07TelemetryUpdateInput>({
    featureId: "R18-F11",
    eventType: "com.meridian.r18.r07_telemetry_error_usage_metering_hook.v1",
    routePath: "/api/v2/alcalen/r07-telemetry-error-usage-metering-hook",
    repository,
    resolveAuth: deps.resolveAuth,
    signingSecret: deps.signingSecret,
    createSchema: r07TelemetryCreateSchema,
    updateSchema: r07TelemetryUpdateSchema,
    circuitBreaker: deps.circuitBreaker,
    rateLimiter: deps.rateLimiter,
    extractDag: (input) => (input.telemetryDag ? input.telemetryDag : null),
    computeDomainPayload: (input, actor, degraded) => {
      const sampling = evaluateAdaptiveSampling(input, actor.tenantId, deps.signingSecret);
      return {
        contractVersion: "contracts.telemetry.otel.v1",
        serviceName: input.serviceName,
        traceId: input.traceId,
        spanCount: input.spanCount,
        errorRatePct: input.errorRatePct,
        hasErrorSpan: input.hasErrorSpan,
        p95LatencyMs: input.p95LatencyMs,
        sloLatencyThresholdMs: input.sloLatencyThresholdMs,
        costAnomalyMultiplier: input.costAnomalyMultiplier,
        headSampleRate: clampHeadSampleRate(input.headSampleRate),
        meteringUnits: input.meteringUnits,
        ...sampling,
        degradedFallback: degraded,
      };
    },
  });

  return {
    ...handlers,
    handleGet: handlers.GET,
    handlePost: handlers.POST,
    handlePatch: handlers.PATCH,
    handleDelete: handlers.DELETE,
  };
}

export {
  clampHeadSampleRate,
  createR07TelemetryPrismaRouteHandlers,
  evaluateAdaptiveSampling,
  r07TelemetryCreateSchema,
  r07TelemetryDagSchema,
  r07TelemetryUpdateSchema,
};
export type {
  AdaptiveSamplingResult,
  R07TelemetryCreateInput,
  R07TelemetryPrismaDeps,
  R07TelemetryUpdateInput,
  SamplingDecision,
};
