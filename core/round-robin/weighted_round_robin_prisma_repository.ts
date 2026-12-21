import { createHash } from "node:crypto";
import { z } from "zod";
import type { AlcalenRole, GuardDecision } from "../../apps/api/v2/src/modules/alcalen/alcalen-auth";
import type { AlcalenBatch9PrismaClient } from "../../apps/api/v2/src/modules/alcalen/alcalen-prisma-types";
import type {
  TenantCircuitBreaker,
  TenantTokenBucketLimiter,
} from "../../apps/api/v2/src/modules/alcalen/alcalen-resilience";
import {
  createAlcalenFeatureRouteHandlers,
  PrismaAlcalenStateRepository,
} from "../../apps/api/v2/src/modules/alcalen/alcalen-route-handler";

const repCapacitySchema = z.object({
  repId: z.string().trim().min(1).max(64),
  weight: z.number().min(0.1).max(10),
  activeLoad: z.number().int().min(0).max(500),
  maxCapacity: z.number().int().min(1).max(500),
  rampFactor: z.number().min(0.1).max(1).default(1),
});

const weightedRoundRobinCreateSchema = z.object({
  queueName: z.string().min(1).max(128),
  reps: z
    .array(repCapacitySchema)
    .min(1)
    .max(50)
    .refine((v) => v.length === new Set(v.map((r) => r.repId)).size, "Duplicate representative"),
  isolationLevel: z.enum(["serializable", "advisory_lock"]).default("advisory_lock"),
  doubleBookingCount: z.number().int().min(0).max(100).default(0),
  idempotencyKey: z.string().min(4).optional(),
  queueNodes: z.array(z.string()).optional(),
  queueEdges: z.array(z.object({ from: z.string(), to: z.string() })).optional(),
});

const weightedRoundRobinUpdateSchema = z.object({
  id: z.string().min(1),
  expectedVersion: z.number().int().min(1),
  status: z.enum(["ACTIVE", "PAUSED", "DEGRADED_FALLBACK"]).optional(),
  doubleBookingCount: z.number().int().min(0).max(100).optional(),
});

type RepCapacityInput = z.infer<typeof repCapacitySchema>;
type WeightedRoundRobinCreateInput = z.infer<typeof weightedRoundRobinCreateSchema>;
type WeightedRoundRobinUpdateInput = z.infer<typeof weightedRoundRobinUpdateSchema>;

interface WeightedRoundRobinPrismaDeps {
  prisma: Pick<AlcalenBatch9PrismaClient, "alcalenWeightedRoundRobinQueueF43" | "alcalenUsageLedger">;
  resolveAuth: (req: {
    headers: Record<string, string | string[] | undefined>;
    requestedTenantId?: string;
    requiredRoles?: readonly AlcalenRole[];
  }) => Promise<GuardDecision>;
  signingSecret: string;
  circuitBreaker?: TenantCircuitBreaker;
  rateLimiter?: TenantTokenBucketLimiter;
}

function selectNextWeightedRep(reps: readonly RepCapacityInput[]): {
  selectedRepId: string | null;
  utilizationRatio: number;
  eligibleCount: number;
} {
  const eligible = reps.filter((r) => r.activeLoad < Math.floor(r.maxCapacity * r.rampFactor));
  if (eligible.length === 0) {
    return { selectedRepId: null, utilizationRatio: 1, eligibleCount: 0 };
  }
  let best = eligible[0];
  let bestScore = best.activeLoad / Math.max(0.1, best.weight * best.rampFactor);
  for (let i = 1; i < eligible.length; i += 1) {
    const candidate = eligible[i];
    const score = candidate.activeLoad / Math.max(0.1, candidate.weight * candidate.rampFactor);
    if (score < bestScore || (score === bestScore && candidate.repId < best.repId)) {
      best = candidate;
      bestScore = score;
    }
  }
  const effectiveCap = Math.max(1, Math.floor(best.maxCapacity * best.rampFactor));
  return {
    selectedRepId: best.repId,
    utilizationRatio: Number((best.activeLoad / effectiveCap).toFixed(4)),
    eligibleCount: eligible.length,
  };
}

function createWeightedRoundRobinPrismaRouteHandlers(deps: WeightedRoundRobinPrismaDeps) {
  class LifecycleRepository extends PrismaAlcalenStateRepository {
    override async updateWithOptimisticLock(
      params: Parameters<PrismaAlcalenStateRepository["updateWithOptimisticLock"]>[0]
    ) {
      const row = await this.findActiveById(params.tenantId, params.id);
      if (!row) return { updated: false, reason: "NOT_FOUND" } as const;
      const conflict = { updated: false, reason: "VERSION_CONFLICT" } as const;
      if (row.version !== params.expectedVersion) return conflict;
      const count = params.payload.doubleBookingCount;
      const prior = JSON.parse(row.payloadJson);
      if (typeof count === "number") {
        if (count < prior.doubleBookingCount) return conflict;
        return super.updateWithOptimisticLock({
          ...params,
          payload: { doubleBookingCount: count, slaCompliant: count === 0 && prior.selectedRepId !== null },
        });
      }
      return super.updateWithOptimisticLock(params);
    }
  }
  const repository = new LifecycleRepository(
    "R18-F43",
    deps.prisma.alcalenWeightedRoundRobinQueueF43,
    deps.prisma.alcalenUsageLedger
  );

  return createAlcalenFeatureRouteHandlers<WeightedRoundRobinCreateInput, WeightedRoundRobinUpdateInput>({
    featureId: "R18-F43",
    eventType: "com.meridian.r18.weighted_capacity_aware_round_robin.v1",
    routePath: "/api/v2/alcalen/weighted-capacity-aware-round-robin",
    repository,
    resolveAuth: deps.resolveAuth,
    signingSecret: deps.signingSecret,
    createSchema: weightedRoundRobinCreateSchema,
    updateSchema: weightedRoundRobinUpdateSchema,
    circuitBreaker: deps.circuitBreaker,
    rateLimiter: deps.rateLimiter,
    extractDag: (input) =>
      input.queueNodes && input.queueEdges ? { nodes: input.queueNodes, edges: input.queueEdges } : null,
    computeDomainPayload: (input, actor, degraded) => {
      const decision = selectNextWeightedRep(input.reps);
      const advisoryLockDigest = createHash("sha256")
        .update(
          `${actor.tenantId}:${input.queueName}:${input.isolationLevel}:${decision.selectedRepId ?? "none"}`
        )
        .digest("hex");
      return {
        contractVersion: "internal.core.v1",
        queueName: input.queueName,
        isolationLevel: input.isolationLevel,
        selectedRepId: decision.selectedRepId,
        eligibleCount: decision.eligibleCount,
        utilizationRatio: decision.utilizationRatio,
        doubleBookingCount: input.doubleBookingCount,
        slaCompliant: input.doubleBookingCount === 0 && decision.selectedRepId !== null,
        advisoryLockDigest,
        degradedFallback: degraded,
      };
    },
  });
}

export {
  createWeightedRoundRobinPrismaRouteHandlers,
  selectNextWeightedRep,
  weightedRoundRobinCreateSchema,
  weightedRoundRobinUpdateSchema,
};
export type {
  RepCapacityInput,
  WeightedRoundRobinCreateInput,
  WeightedRoundRobinPrismaDeps,
  WeightedRoundRobinUpdateInput,
};
