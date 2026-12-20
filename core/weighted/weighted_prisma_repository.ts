import { createHmac } from "node:crypto";
import { z } from "zod";
import type { AlcalenRole, GuardDecision } from "../../apps/api/v2/src/modules/alcalen/alcalen-auth";
import type { AlcalenBatch1PrismaClient } from "../../apps/api/v2/src/modules/alcalen/alcalen-prisma-types";
import type {
  TenantCircuitBreaker,
  TenantTokenBucketLimiter,
} from "../../apps/api/v2/src/modules/alcalen/alcalen-resilience";
import {
  createAlcalenFeatureRouteHandlers,
  PrismaAlcalenStateRepository,
} from "../../apps/api/v2/src/modules/alcalen/alcalen-route-handler";

const weightedRoutingCreateSchema = z.object({
  poolName: z.string().min(2),
  hosts: z
    .array(
      z.object({
        hostId: z.string().min(1),
        weight: z.number().int().min(1).max(100),
        slaResponseMs: z.number().int().min(10).max(60000),
        cooldownUntilMs: z.number().int().min(0).optional(),
      })
    )
    .min(1),
  slaTargetMs: z.number().int().min(10).max(60000).default(180),
  idempotencyKey: z.string().min(4).optional(),
  pipelineNodes: z.array(z.string()).optional(),
  pipelineEdges: z.array(z.object({ from: z.string(), to: z.string() })).optional(),
});

const weightedRoutingUpdateSchema = z.object({
  id: z.string().min(1),
  expectedVersion: z.number().int().min(1),
  status: z.enum(["ACTIVE", "PAUSED", "DEGRADED_FALLBACK"]).optional(),
  slaTargetMs: z.number().int().min(10).max(60000).optional(),
});

type WeightedRoutingCreateInput = z.infer<typeof weightedRoutingCreateSchema>;
type WeightedRoutingUpdateInput = z.infer<typeof weightedRoutingUpdateSchema>;

interface WeightedPrismaDeps {
  prisma: Pick<AlcalenBatch1PrismaClient, "alcalenCoreF01State" | "alcalenUsageLedger">;
  resolveAuth: (req: {
    headers: Record<string, string | string[] | undefined>;
    requestedTenantId?: string;
    requiredRoles?: readonly AlcalenRole[];
  }) => Promise<GuardDecision>;
  signingSecret: string;
  circuitBreaker?: TenantCircuitBreaker;
  rateLimiter?: TenantTokenBucketLimiter;
  nowMs?: () => number;
}

/**
 * Selects the optimal eligible host using smooth WRR effective-weight scoring
 * with deterministic deficit tie-breaking (effectiveWeight, SLA latency, hostId).
 * Never short-circuits on cooled-down hosts (enforcing cooldowns even in degraded mode).
 */
function selectEligibleHost(
  hosts: WeightedRoutingCreateInput["hosts"],
  slaTargetMs: number,
  now: number
): {
  selectedHostId: string | null;
  cooledDownCount: number;
  selectionScore: number;
  effectiveWeight: number;
} {
  let bestHostId: string | null = null;
  let bestScore = -1;
  let bestSlaMs = Number.POSITIVE_INFINITY;
  let bestEffectiveWeight = 0;
  let cooledDownCount = 0;

  let totalWeight = 0;
  for (const host of hosts) {
    if (host.cooldownUntilMs === undefined || host.cooldownUntilMs <= now) {
      totalWeight += host.weight;
    }
  }

  for (const host of hosts) {
    if (host.cooldownUntilMs !== undefined && host.cooldownUntilMs > now) {
      cooledDownCount += 1;
      continue;
    }
    const slaBonus = host.slaResponseMs <= slaTargetMs ? 2 : 1;
    const effectiveWeight = host.weight * slaBonus;
    const currentDeficit = totalWeight > 0 ? effectiveWeight / totalWeight : 0;
    const score = effectiveWeight;
    const isBetterScore = score > bestScore;
    const isBetterTie =
      score === bestScore &&
      (host.slaResponseMs < bestSlaMs ||
        (host.slaResponseMs === bestSlaMs &&
          bestHostId !== null &&
          host.hostId.localeCompare(bestHostId) < 0));

    if (isBetterScore || isBetterTie) {
      bestScore = score;
      bestHostId = host.hostId;
      bestSlaMs = host.slaResponseMs;
      bestEffectiveWeight = Number((effectiveWeight + currentDeficit).toFixed(4));
    }
  }

  return {
    selectedHostId: bestHostId,
    cooledDownCount,
    selectionScore: bestScore < 0 ? 0 : bestScore,
    effectiveWeight: bestHostId === null ? 0 : bestEffectiveWeight,
  };
}

function createWeightedPrismaRouteHandlers(deps: WeightedPrismaDeps) {
  const repository = new PrismaAlcalenStateRepository(
    "R18-F01",
    deps.prisma.alcalenCoreF01State,
    deps.prisma.alcalenUsageLedger
  );
  const nowFn = deps.nowMs ?? (() => Date.now());

  return createAlcalenFeatureRouteHandlers<WeightedRoutingCreateInput, WeightedRoutingUpdateInput>({
    featureId: "R18-F01",
    eventType: "com.meridian.r18.weighted_round_robin_sla_routing.v1",
    routePath: "/api/v2/alcalen/weighted-round-robin-sla-routing",
    repository,
    resolveAuth: deps.resolveAuth,
    signingSecret: deps.signingSecret,
    createSchema: weightedRoutingCreateSchema,
    updateSchema: weightedRoutingUpdateSchema,
    circuitBreaker: deps.circuitBreaker,
    rateLimiter: deps.rateLimiter,
    extractDag: (input) =>
      input.pipelineNodes && input.pipelineEdges
        ? { nodes: input.pipelineNodes, edges: input.pipelineEdges }
        : null,
    computeDomainPayload: (input, actor, degraded) => {
      const selection = selectEligibleHost(input.hosts, input.slaTargetMs, nowFn());
      const allHostsCooledDown = selection.selectedHostId === null;
      const routingDigest = createHmac("sha256", deps.signingSecret)
        .update(`${actor.tenantId}:${input.poolName}:${selection.selectedHostId ?? "none"}`)
        .digest("hex");
      return {
        poolName: input.poolName,
        slaTargetMs: input.slaTargetMs,
        hostCount: input.hosts.length,
        selectedHostId: selection.selectedHostId,
        cooledDownCount: selection.cooledDownCount,
        selectionScore: selection.selectionScore,
        effectiveWeight: selection.effectiveWeight,
        allHostsCooledDown,
        routingDigest,
        degradedFallback: degraded,
      };
    },
  });
}

export {
  createWeightedPrismaRouteHandlers,
  selectEligibleHost,
  weightedRoutingCreateSchema,
  weightedRoutingUpdateSchema,
};
export type { WeightedPrismaDeps, WeightedRoutingCreateInput, WeightedRoutingUpdateInput };
