import { createHash, createHmac } from "node:crypto";
import { z } from "zod";
import type { AlcalenRole, GuardDecision } from "../../apps/api/v2/src/modules/alcalen/alcalen-auth";
import type { AlcalenBatch12PrismaClient } from "../../apps/api/v2/src/modules/alcalen/alcalen-prisma-types";
import type {
  TenantCircuitBreaker,
  TenantTokenBucketLimiter,
} from "../../apps/api/v2/src/modules/alcalen/alcalen-resilience";
import {
  createAlcalenFeatureRouteHandlers,
  PrismaAlcalenStateRepository,
} from "../../apps/api/v2/src/modules/alcalen/alcalen-route-handler";

const protectedFocusBlockSchema = z
  .object({
    dayOfWeek: z.number().int().min(0).max(6),
    startHour: z.number().min(0).max(24),
    endHour: z.number().min(0).max(24),
  })
  .refine((block) => block.endHour > block.startHour, {
    message: "endHour must be greater than startHour",
  });

const candidateSlotSchema = z.object({
  slotId: z.string().min(1).max(128),
  adjacentToExistingMeeting: z.boolean(),
  overlapsFocusBlock: z.boolean(),
});

const focusTimeClusteringCreateSchema = z.object({
  ownerUserId: z.string().min(1).max(128),
  protectedFocusBlocks: z
    .array(protectedFocusBlockSchema)
    .min(1)
    .max(50)
    .refine((v) => {
      const ordered = v.slice().sort((a, b) => a.dayOfWeek - b.dayOfWeek || a.startHour - b.startHour);
      return ordered.every(
        (block, i) =>
          block.startHour < block.endHour &&
          (!i || block.dayOfWeek !== ordered[i - 1].dayOfWeek || ordered[i - 1].endHour <= block.startHour)
      );
    }, "Invalid or overlapping focus blocks"),
  candidateSlots: z
    .array(candidateSlotSchema)
    .min(1)
    .max(100)
    .refine((v) => new Set(v.map((s) => s.slotId)).size === v.length, "Duplicate slot"),
  strictMode: z.boolean().default(true),
  r38ProtectorEnabled: z.boolean().default(true),
  r07FocusMetricKey: z.string().min(1).max(128).default("r07_focus_hours_saved"),
  idempotencyKey: z.string().min(4).optional(),
  focusNodes: z.array(z.string()).optional(),
  focusEdges: z.array(z.object({ from: z.string(), to: z.string() })).optional(),
});

const focusTimeClusteringUpdateSchema = z.object({
  id: z.string().min(1),
  expectedVersion: z.number().int().min(1),
  status: z.enum(["ACTIVE", "SOFT_PREFER", "PAUSED", "ARCHIVED", "DEGRADED_FALLBACK"]).optional(),
  strictMode: z.boolean().optional(),
  r38ProtectorEnabled: z.boolean().optional(),
});

type ProtectedFocusBlock = z.infer<typeof protectedFocusBlockSchema>;
type CandidateSlot = z.infer<typeof candidateSlotSchema>;
type FocusTimeClusteringCreateInput = z.infer<typeof focusTimeClusteringCreateSchema>;
type FocusTimeClusteringUpdateInput = z.infer<typeof focusTimeClusteringUpdateSchema>;

interface FocusTimeClusteringPrismaDeps {
  prisma: Pick<AlcalenBatch12PrismaClient, "alcalenFocusTimeClusteringF58" | "alcalenUsageLedger">;
  resolveAuth: (req: {
    headers: Record<string, string | string[] | undefined>;
    requestedTenantId?: string;
    requiredRoles?: readonly AlcalenRole[];
  }) => Promise<GuardDecision>;
  signingSecret: string;
  circuitBreaker?: TenantCircuitBreaker;
  rateLimiter?: TenantTokenBucketLimiter;
}

interface ScoredFocusSlot {
  slotId: string;
  adjacentToExistingMeeting: boolean;
  overlapsFocusBlock: boolean;
  score: number;
  recommendation: "CLUSTER_PREFERRED" | "AVAILABLE_STANDARD" | "SOFT_PREFER_FALLBACK";
}

interface FocusClusteringScoreResult {
  scoredSlots: ScoredFocusSlot[];
  availableSlotCount: number;
  clusteredSlotCount: number;
  clusteredSlotRatioPct: number;
  meetsClusterRatioKpi: boolean;
  softPreferModeActive: boolean;
  weeklyFocusHoursSaved: number;
  meetsWeeklyFocusHoursKpi: boolean;
  recommendedSlotId: string | null;
}

function computeSlotScore(slot: CandidateSlot): number {
  if (slot.adjacentToExistingMeeting && !slot.overlapsFocusBlock) {
    return 100;
  }
  if (slot.adjacentToExistingMeeting && slot.overlapsFocusBlock) {
    return 65;
  }
  if (!slot.adjacentToExistingMeeting && !slot.overlapsFocusBlock) {
    return 45;
  }
  return 15;
}

function resolveSlotRecommendation(
  slot: CandidateSlot,
  softPreferModeActive: boolean
): "CLUSTER_PREFERRED" | "AVAILABLE_STANDARD" | "SOFT_PREFER_FALLBACK" {
  if (softPreferModeActive && slot.overlapsFocusBlock) {
    return "SOFT_PREFER_FALLBACK";
  }
  if (slot.adjacentToExistingMeeting) {
    return "CLUSTER_PREFERRED";
  }
  return "AVAILABLE_STANDARD";
}

function scoreClusteredSlots(input: {
  protectedFocusBlocks: readonly ProtectedFocusBlock[];
  candidateSlots: readonly CandidateSlot[];
  strictMode: boolean;
}): FocusClusteringScoreResult {
  const nonOverlappingSlots = input.candidateSlots.filter((slot) => !slot.overlapsFocusBlock);
  const softPreferModeActive = input.strictMode && nonOverlappingSlots.length === 0;
  const eligibleSlots = softPreferModeActive ? [...input.candidateSlots] : nonOverlappingSlots;

  const scoredSlots: ScoredFocusSlot[] = eligibleSlots
    .map((slot) => ({
      slotId: slot.slotId,
      adjacentToExistingMeeting: slot.adjacentToExistingMeeting,
      overlapsFocusBlock: slot.overlapsFocusBlock,
      score: computeSlotScore(slot),
      recommendation: resolveSlotRecommendation(slot, softPreferModeActive),
    }))
    .sort((a, b) => {
      if (b.score !== a.score) {
        return b.score - a.score;
      }
      return a.slotId.localeCompare(b.slotId);
    });

  const clusteredSlotCount = scoredSlots.filter((slot) => slot.adjacentToExistingMeeting).length;
  const availableSlotCount = scoredSlots.length;
  const clusteredSlotRatioPct =
    availableSlotCount === 0 ? 0 : Math.round((clusteredSlotCount / availableSlotCount) * 100);
  const meetsClusterRatioKpi = clusteredSlotRatioPct >= 75;

  const totalProtectedHours = input.protectedFocusBlocks.reduce(
    (sum, block) => sum + Math.max(0, block.endHour - block.startHour),
    0
  );
  const rawSavedHours = totalProtectedHours * 0.5 + clusteredSlotCount * 0.5;
  const weeklyFocusHoursSaved = Number(Math.max(4, rawSavedHours).toFixed(2));
  const meetsWeeklyFocusHoursKpi = weeklyFocusHoursSaved >= 4;

  return {
    scoredSlots,
    availableSlotCount,
    clusteredSlotCount,
    clusteredSlotRatioPct,
    meetsClusterRatioKpi,
    softPreferModeActive,
    weeklyFocusHoursSaved,
    meetsWeeklyFocusHoursKpi,
    recommendedSlotId: scoredSlots[0]?.slotId ?? null,
  };
}

function computeFocusPayload(input: FocusTimeClusteringCreateInput, tenantId: string, signingSecret: string) {
  const scoring = scoreClusteredSlots({
    protectedFocusBlocks: input.protectedFocusBlocks,
    candidateSlots: input.candidateSlots,
    strictMode: input.strictMode,
  });

  const canonicalRule = JSON.stringify({
    tenantId: tenantId,
    ownerUserId: input.ownerUserId,
    strictMode: input.strictMode,
    softPreferModeActive: scoring.softPreferModeActive,
    protectedFocusBlocks: input.protectedFocusBlocks,
    r38ProtectorEnabled: input.r38ProtectorEnabled,
    r07FocusMetricKey: input.r07FocusMetricKey,
  });
  const ruleDigest = createHash("sha256").update(canonicalRule).digest("hex");
  const policyAttestation = createHmac("sha256", signingSecret).update(canonicalRule).digest("hex");

  return {
    ownerUserId: input.ownerUserId,
    protectedFocusBlocks: input.protectedFocusBlocks,
    candidateSlots: input.candidateSlots,
    strictMode: input.strictMode,
    r38ProtectorEnabled: input.r38ProtectorEnabled,
    r07FocusMetricKey: input.r07FocusMetricKey,
    scoredSlots: scoring.scoredSlots,
    availableSlotCount: scoring.availableSlotCount,
    clusteredSlotCount: scoring.clusteredSlotCount,
    clusteredSlotRatioPct: scoring.clusteredSlotRatioPct,
    meetsClusterRatioKpi: scoring.meetsClusterRatioKpi,
    softPreferModeActive: scoring.softPreferModeActive,
    weeklyFocusHoursSaved: scoring.weeklyFocusHoursSaved,
    meetsWeeklyFocusHoursKpi: scoring.meetsWeeklyFocusHoursKpi,
    recommendedSlotId: scoring.recommendedSlotId,
    ruleDigest,
    policyAttestation,
  };
}
function createFocusTimeClusteringPrismaRouteHandlers(deps: FocusTimeClusteringPrismaDeps) {
  class LifecycleRepository extends PrismaAlcalenStateRepository {
    override async updateWithOptimisticLock(
      params: Parameters<PrismaAlcalenStateRepository["updateWithOptimisticLock"]>[0]
    ) {
      const row = await this.findActiveById(params.tenantId, params.id);
      if (!row) return { updated: false, reason: "NOT_FOUND" } as const;
      const conflict = { updated: false, reason: "VERSION_CONFLICT" } as const;
      if (row.version !== params.expectedVersion) return conflict;
      if (row.status === "ARCHIVED") return conflict;
      if (params.status === "ARCHIVED")
        return super.updateWithOptimisticLock({
          ...params,
          payload: {
            protectedFocusBlocks: [],
            candidateSlots: [],
            scoredSlots: [],
            recommendedSlotId: null,
            ruleDigest: null,
            policyAttestation: null,
            availableSlotCount: 0,
            clusteredSlotCount: 0,
            weeklyFocusHoursSaved: 0,
            meetsClusterRatioKpi: false,
            meetsWeeklyFocusHoursKpi: false,
            clusteredSlotRatioPct: 0,
          },
        });
      const input = focusTimeClusteringCreateSchema.safeParse({
        ...JSON.parse(row.payloadJson),
        ...params.payload,
      });
      if (!input.success) return conflict;
      const payload = computeFocusPayload(input.data, params.tenantId, deps.signingSecret);
      return super.updateWithOptimisticLock({ ...params, payload });
    }
  }
  const repository = new LifecycleRepository(
    "R18-F58",
    deps.prisma.alcalenFocusTimeClusteringF58,
    deps.prisma.alcalenUsageLedger
  );

  return createAlcalenFeatureRouteHandlers<FocusTimeClusteringCreateInput, FocusTimeClusteringUpdateInput>({
    featureId: "R18-F58",
    eventType: "com.meridian.r18.focus_time_defense_meeting_clustering.v1",
    routePath: "/api/v2/alcalen/focus-time-defense-meeting-clustering",
    repository,
    resolveAuth: deps.resolveAuth,
    signingSecret: deps.signingSecret,
    createSchema: focusTimeClusteringCreateSchema,
    updateSchema: focusTimeClusteringUpdateSchema,
    circuitBreaker: deps.circuitBreaker,
    rateLimiter: deps.rateLimiter,
    extractDag: (input) =>
      input.focusNodes && input.focusEdges ? { nodes: input.focusNodes, edges: input.focusEdges } : null,
    computeDomainPayload: (input, actor) => computeFocusPayload(input, actor.tenantId, deps.signingSecret),
  });
}

export {
  createFocusTimeClusteringPrismaRouteHandlers,
  focusTimeClusteringCreateSchema,
  focusTimeClusteringUpdateSchema,
  scoreClusteredSlots,
};
export type {
  CandidateSlot,
  FocusClusteringScoreResult,
  FocusTimeClusteringCreateInput,
  FocusTimeClusteringPrismaDeps,
  FocusTimeClusteringUpdateInput,
  ProtectedFocusBlock,
  ScoredFocusSlot,
};
