import { createHmac } from "node:crypto";
import { z } from "zod";
import type { AlcalenRole, GuardDecision } from "../../apps/api/v2/src/modules/alcalen/alcalen-auth";
import type { AlcalenBatch2PrismaClient } from "../../apps/api/v2/src/modules/alcalen/alcalen-prisma-types";
import type {
  TenantCircuitBreaker,
  TenantTokenBucketLimiter,
} from "../../apps/api/v2/src/modules/alcalen/alcalen-resilience";
import {
  createAlcalenFeatureRouteHandlers,
  PrismaAlcalenStateRepository,
} from "../../apps/api/v2/src/modules/alcalen/alcalen-route-handler";

const RRF_K = 60;

const aiReschedulerCreateSchema = z.object({
  bookingUid: z.string().min(3),
  naturalLanguagePrompt: z.string().min(5).max(1000),
  timezone: z.string().min(2),
  candidateSlots: z
    .array(
      z.object({
        slotIso: z.string().datetime(),
        lexicalRank: z.number().int().min(1),
        semanticRank: z.number().int().min(1),
      })
    )
    .min(1)
    .max(100),
  idempotencyKey: z.string().min(4).optional(),
  queryNodes: z.array(z.string()).optional(),
  queryEdges: z.array(z.object({ from: z.string(), to: z.string() })).optional(),
});

const aiReschedulerUpdateSchema = z.object({
  id: z.string().min(1),
  expectedVersion: z.number().int().min(1),
  status: z.enum(["ACTIVE", "RESCHEDULED", "REJECTED", "DEGRADED_FALLBACK"]).optional(),
});

type AiReschedulerCreateInput = z.infer<typeof aiReschedulerCreateSchema>;
type AiReschedulerUpdateInput = z.infer<typeof aiReschedulerUpdateSchema>;

interface AiReschedulerPrismaDeps {
  prisma: Pick<AlcalenBatch2PrismaClient, "alcalenCoreF06State" | "alcalenUsageLedger">;
  resolveAuth: (req: {
    headers: Record<string, string | string[] | undefined>;
    requestedTenantId?: string;
    requiredRoles?: readonly AlcalenRole[];
  }) => Promise<GuardDecision>;
  signingSecret: string;
  circuitBreaker?: TenantCircuitBreaker;
  rateLimiter?: TenantTokenBucketLimiter;
}

interface RankedCandidateSlot {
  slotIso: string;
  lexicalRank: number;
  semanticRank: number;
  rrfScore: number;
}

function redactPromptPii(rawPrompt: string): string {
  return rawPrompt
    .replace(/\b\d{3}-\d{2}-\d{4}\b/g, "[REDACTED_SSN]")
    .replace(/\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g, "[REDACTED_EMAIL]");
}

/**
 * Ranks candidate reschedule slots using Reciprocal Rank Fusion (k=60):
 * score = 1 / (60 + lexicalRank) + 1 / (60 + semanticRank).
 */
function rankCandidateSlotsByRrf(slots: AiReschedulerCreateInput["candidateSlots"]): {
  bestSlotIso: string;
  bestRrfScore: number;
  rankedSlots: RankedCandidateSlot[];
} {
  const rankedSlots: RankedCandidateSlot[] = slots
    .map((slot) => ({
      slotIso: slot.slotIso,
      lexicalRank: slot.lexicalRank,
      semanticRank: slot.semanticRank,
      rrfScore: Number((1 / (RRF_K + slot.lexicalRank) + 1 / (RRF_K + slot.semanticRank)).toFixed(8)),
    }))
    .sort((a, b) => b.rrfScore - a.rrfScore || a.slotIso.localeCompare(b.slotIso));

  const best = rankedSlots[0];
  return {
    bestSlotIso: best.slotIso,
    bestRrfScore: best.rrfScore,
    rankedSlots,
  };
}

function createAiReschedulerPrismaRouteHandlers(deps: AiReschedulerPrismaDeps) {
  const repository = new PrismaAlcalenStateRepository(
    "R18-F06",
    deps.prisma.alcalenCoreF06State,
    deps.prisma.alcalenUsageLedger
  );

  return createAlcalenFeatureRouteHandlers<AiReschedulerCreateInput, AiReschedulerUpdateInput>({
    featureId: "R18-F06",
    eventType: "com.meridian.r18.ai_natural_language_rescheduler.v1",
    routePath: "/api/v2/alcalen/ai-natural-language-rescheduler",
    repository,
    resolveAuth: deps.resolveAuth,
    signingSecret: deps.signingSecret,
    createSchema: aiReschedulerCreateSchema,
    updateSchema: aiReschedulerUpdateSchema,
    circuitBreaker: deps.circuitBreaker,
    rateLimiter: deps.rateLimiter,
    extractDag: (input) =>
      input.queryNodes && input.queryEdges ? { nodes: input.queryNodes, edges: input.queryEdges } : null,
    computeDomainPayload: (input, actor, degraded) => {
      const ranking = rankCandidateSlotsByRrf(input.candidateSlots);
      const sanitizedPrompt = redactPromptPii(input.naturalLanguagePrompt);
      const queryDigest = createHmac("sha256", deps.signingSecret)
        .update(
          `${actor.tenantId}:${input.bookingUid}:${input.timezone}:${sanitizedPrompt}:${ranking.bestSlotIso}`,
          "utf8"
        )
        .digest("hex");

      return {
        bookingUid: input.bookingUid,
        timezone: input.timezone,
        naturalLanguagePrompt: sanitizedPrompt,
        sanitizedPrompt,
        candidateCount: input.candidateSlots.length,
        bestSlotIso: ranking.bestSlotIso,
        bestRrfScore: ranking.bestRrfScore,
        rankedSlots: ranking.rankedSlots,
        queryDigest,
        degradedFallback: degraded,
      };
    },
  });
}

export {
  aiReschedulerCreateSchema,
  aiReschedulerUpdateSchema,
  createAiReschedulerPrismaRouteHandlers,
  rankCandidateSlotsByRrf,
};
export type {
  AiReschedulerCreateInput,
  AiReschedulerPrismaDeps,
  AiReschedulerUpdateInput,
  RankedCandidateSlot,
};
