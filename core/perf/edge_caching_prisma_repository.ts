import { createHmac } from "node:crypto";
import { z } from "zod";
import type { AlcalenRole, GuardDecision } from "../../apps/api/v2/src/modules/alcalen/alcalen-auth";
import type { AlcalenBatch5PrismaClient } from "../../apps/api/v2/src/modules/alcalen/alcalen-prisma-types";
import type {
  TenantCircuitBreaker,
  TenantTokenBucketLimiter,
} from "../../apps/api/v2/src/modules/alcalen/alcalen-resilience";
import {
  createAlcalenFeatureRouteHandlers,
  PrismaAlcalenStateRepository,
} from "../../apps/api/v2/src/modules/alcalen/alcalen-route-handler";

const P95_REDUCTION_SLA_PERCENT = 40;

const cacheTierSchema = z.enum(["edge_lru", "redis_cluster", "hybrid_lru_redis"]);
const streamingModeSchema = z.enum(["sse", "ndjson", "chunked_http", "disabled"]);

const edgeCachingCreateSchema = z
  .object({
    cacheNamespace: z.string().min(2),
    routePattern: z
      .string()
      .min(1)
      .max(512)
      .refine(
        (v) =>
          v.startsWith("/") &&
          !v.startsWith("//") &&
          !v.includes("..") &&
          !v.includes("?") &&
          !v.includes("#"),
        "Invalid cache route"
      ),
    cacheTier: cacheTierSchema.default("hybrid_lru_redis"),
    streamingMode: streamingModeSchema.default("sse"),
    baselineP95Ms: z.number().positive(),
    optimizedP95Ms: z.number().min(0),
    totalRequests: z.number().int().min(1).default(1000),
    originFetches: z.number().int().min(0).default(120),
    cacheHits: z.number().int().min(0).default(850),
    cacheMisses: z.number().int().min(0).default(150),
    baseTtlSeconds: z.number().int().min(1).max(86400).default(60),
    maxEntriesLru: z.number().int().min(16).max(1_000_000).default(10_000),
    staleWhileRevalidateSeconds: z.number().int().min(0).max(3600).default(30),
    idempotencyKey: z.string().min(4).optional(),
    pipelineNodes: z.array(z.string()).optional(),
    pipelineEdges: z.array(z.object({ from: z.string(), to: z.string() })).optional(),
  })
  .refine(
    (data) =>
      Number.isSafeInteger(data.totalRequests) &&
      data.originFetches <= data.totalRequests &&
      data.cacheHits + data.cacheMisses === data.totalRequests,
    "Inconsistent request counters"
  );
const edgeCachingUpdateSchema = z.object({
  id: z.string().min(1),
  expectedVersion: z.number().int().min(1),
  status: z.enum(["ACTIVE", "BENCHMARKING", "SLA_BREACHED", "DEGRADED", "DISABLED"]).optional(),
  cacheTier: cacheTierSchema.optional(),
  streamingMode: streamingModeSchema.optional(),
  optimizedP95Ms: z.number().min(0).optional(),
  baseTtlSeconds: z.number().int().min(1).max(86400).optional(),
  staleWhileRevalidateSeconds: z.number().int().min(0).max(3600).optional(),
});

type CacheTier = z.infer<typeof cacheTierSchema>;
type StreamingMode = z.infer<typeof streamingModeSchema>;
type EdgeCachingCreateInput = z.infer<typeof edgeCachingCreateSchema>;
type EdgeCachingUpdateInput = z.infer<typeof edgeCachingUpdateSchema>;
type EdgeCachingSlaStatus = "SLA_COMPLIANT" | "SLA_BREACHED";

interface AdaptiveTtlPolicy {
  tier: CacheTier;
  effectiveTtlSeconds: number;
  staleWhileRevalidateSeconds: number;
  evictionPolicy: "lru_adaptive" | "redis_lfu_ttl" | "hybrid_tiered_lru_redis";
  maxEntriesLru: number;
}

interface EdgeCachingPrismaDeps {
  prisma: Pick<AlcalenBatch5PrismaClient, "alcalenPerfBenchmarkRunF21" | "alcalenUsageLedger">;
  resolveAuth: (req: {
    headers: Record<string, string | string[] | undefined>;
    requestedTenantId?: string;
    requiredRoles?: readonly AlcalenRole[];
  }) => Promise<GuardDecision>;
  signingSecret: string;
  circuitBreaker?: TenantCircuitBreaker;
  rateLimiter?: TenantTokenBucketLimiter;
}

function roundToTwoDecimals(value: number): number {
  return Math.round(value * 100) / 100;
}

function roundToFourDecimals(value: number): number {
  return Math.round(value * 10000) / 10000;
}

function computeSingleflightCoalescingRatio(totalRequests: number, originFetches: number): number {
  if (totalRequests <= 0) {
    return 0;
  }
  const boundedOrigin = Math.min(Math.max(originFetches, 0), totalRequests);
  const coalesced = totalRequests - boundedOrigin;
  return roundToFourDecimals(coalesced / totalRequests);
}

function computeCacheHitRate(cacheHits: number, cacheMisses: number): number {
  const totalLookups = cacheHits + cacheMisses;
  if (totalLookups <= 0) {
    return 0;
  }
  return roundToFourDecimals(cacheHits / totalLookups);
}

function computeP95ReductionPercent(baselineP95Ms: number, optimizedP95Ms: number): number {
  if (baselineP95Ms <= 0) {
    return 0;
  }
  return roundToTwoDecimals(((baselineP95Ms - optimizedP95Ms) / baselineP95Ms) * 100);
}

function resolveEvictionPolicy(tier: CacheTier): AdaptiveTtlPolicy["evictionPolicy"] {
  if (tier === "edge_lru") {
    return "lru_adaptive";
  }
  if (tier === "redis_cluster") {
    return "redis_lfu_ttl";
  }
  return "hybrid_tiered_lru_redis";
}

function buildAdaptiveTtlPolicy(
  input: EdgeCachingCreateInput,
  hitRate: number,
  degraded: boolean
): AdaptiveTtlPolicy {
  let multiplier = 1;
  if (degraded) {
    multiplier = 0.5;
  } else if (hitRate >= 0.85) {
    multiplier = 2;
  } else if (hitRate < 0.5) {
    multiplier = 0.75;
  }

  const effectiveTtlSeconds = Math.max(1, Math.round(input.baseTtlSeconds * multiplier));
  return {
    tier: input.cacheTier,
    effectiveTtlSeconds,
    staleWhileRevalidateSeconds: input.staleWhileRevalidateSeconds,
    evictionPolicy: resolveEvictionPolicy(input.cacheTier),
    maxEntriesLru: input.maxEntriesLru,
  };
}

function buildEdgeCachingManifest(
  input: EdgeCachingCreateInput,
  tenantId: string,
  signingSecret: string,
  degraded: boolean
): Record<string, unknown> {
  const coalescingRatio = computeSingleflightCoalescingRatio(input.totalRequests, input.originFetches);
  const cacheHitRate = computeCacheHitRate(input.cacheHits, input.cacheMisses);
  const reductionPercent = computeP95ReductionPercent(input.baselineP95Ms, input.optimizedP95Ms);
  const slaCompliant = reductionPercent >= P95_REDUCTION_SLA_PERCENT;
  const slaStatus: EdgeCachingSlaStatus = slaCompliant ? "SLA_COMPLIANT" : "SLA_BREACHED";
  const ttlPolicy = buildAdaptiveTtlPolicy(input, cacheHitRate, degraded);

  const canonicalKeyInput = JSON.stringify({
    tenantId,
    contractVersion: "internal.core.v1",
    cacheNamespace: input.cacheNamespace,
    routePattern: input.routePattern,
    cacheTier: input.cacheTier,
    streamingMode: input.streamingMode,
    effectiveTtlSeconds: ttlPolicy.effectiveTtlSeconds,
  });
  const cacheKeyDigest = createHmac("sha256", signingSecret).update(canonicalKeyInput).digest("hex");

  return {
    contractVersion: "internal.core.v1",
    cacheNamespace: input.cacheNamespace,
    routePattern: input.routePattern,
    streamingMode: input.streamingMode,
    baseTtlSeconds: input.baseTtlSeconds,
    baselineP95Ms: input.baselineP95Ms,
    optimizedP95Ms: input.optimizedP95Ms,
    reductionPercent,
    p95ReductionSlaThresholdPercent: P95_REDUCTION_SLA_PERCENT,
    slaCompliant,
    slaStatus,
    singleflight: {
      totalRequests: input.totalRequests,
      originFetches: input.originFetches,
      coalescingRatio,
    },
    cacheStats: {
      cacheHits: input.cacheHits,
      cacheMisses: input.cacheMisses,
      cacheHitRate,
    },
    ttlPolicy,
    cacheKeyDigest,
    degradedFallback: degraded,
  };
}

function createEdgeCachingPrismaRouteHandlers(deps: EdgeCachingPrismaDeps) {
  class LifecycleRepository extends PrismaAlcalenStateRepository {
    override async updateWithOptimisticLock(
      params: Parameters<PrismaAlcalenStateRepository["updateWithOptimisticLock"]>[0]
    ) {
      const row = await this.findActiveById(params.tenantId, params.id);
      if (!row) return { updated: false, reason: "NOT_FOUND" } as const;
      const conflict = { updated: false, reason: "VERSION_CONFLICT" } as const;
      if (row.version !== params.expectedVersion) return conflict;
      const prior = JSON.parse(row.payloadJson);
      if (!Object.keys(params.payload).length) return super.updateWithOptimisticLock(params);
      if (!prior.baseTtlSeconds && params.payload.baseTtlSeconds === undefined) return conflict;
      const data = edgeCachingCreateSchema.safeParse({
        ...prior,
        ...prior.singleflight,
        ...prior.cacheStats,
        cacheTier: prior.ttlPolicy.tier,
        maxEntriesLru: prior.ttlPolicy.maxEntriesLru,
        staleWhileRevalidateSeconds: prior.ttlPolicy.staleWhileRevalidateSeconds,
        ...params.payload,
      });
      if (!data.success) return conflict;
      const payload = buildEdgeCachingManifest(
        data.data,
        params.tenantId,
        deps.signingSecret,
        prior.degradedFallback === true
      );
      return super.updateWithOptimisticLock({ ...params, payload });
    }
  }
  const repository = new LifecycleRepository(
    "R18-F21",
    deps.prisma.alcalenPerfBenchmarkRunF21,
    deps.prisma.alcalenUsageLedger
  );

  return createAlcalenFeatureRouteHandlers<EdgeCachingCreateInput, EdgeCachingUpdateInput>({
    featureId: "R18-F21",
    eventType: "com.meridian.r18.edge_caching_streaming_latency_optimization.v1",
    routePath: "/api/v2/alcalen/edge-caching",
    repository,
    resolveAuth: deps.resolveAuth,
    signingSecret: deps.signingSecret,
    createSchema: edgeCachingCreateSchema,
    updateSchema: edgeCachingUpdateSchema,
    circuitBreaker: deps.circuitBreaker,
    rateLimiter: deps.rateLimiter,
    extractDag: (input) =>
      input.pipelineNodes && input.pipelineEdges
        ? { nodes: input.pipelineNodes, edges: input.pipelineEdges }
        : null,
    computeDomainPayload: (input, actor, degraded) =>
      buildEdgeCachingManifest(input, actor.tenantId, deps.signingSecret, degraded),
  });
}

export {
  buildAdaptiveTtlPolicy,
  buildEdgeCachingManifest,
  cacheTierSchema,
  computeCacheHitRate,
  computeP95ReductionPercent,
  computeSingleflightCoalescingRatio,
  createEdgeCachingPrismaRouteHandlers,
  edgeCachingCreateSchema,
  edgeCachingUpdateSchema,
  P95_REDUCTION_SLA_PERCENT,
  streamingModeSchema,
};
export type {
  AdaptiveTtlPolicy,
  CacheTier,
  EdgeCachingCreateInput,
  EdgeCachingPrismaDeps,
  EdgeCachingSlaStatus,
  EdgeCachingUpdateInput,
  StreamingMode,
};
