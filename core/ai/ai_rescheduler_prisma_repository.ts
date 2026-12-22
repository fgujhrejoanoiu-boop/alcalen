import { createHmac } from "node:crypto";
import type { PrismaTransaction } from "@calcom/prisma";
import { z } from "zod";
import type { AlcalenRole, GuardDecision } from "../../apps/api/v2/src/modules/alcalen/alcalen-auth";
import type { AlcalenBatch2PrismaClient } from "../../apps/api/v2/src/modules/alcalen/alcalen-prisma-types";
import type {
  TenantCircuitBreaker,
  TenantTokenBucketLimiter,
} from "../../apps/api/v2/src/modules/alcalen/alcalen-resilience";
import {
  AlcalenDomainInvariantError,
  createAlcalenFeatureRouteHandlers,
  PrismaAlcalenStateRepository,
} from "../../apps/api/v2/src/modules/alcalen/alcalen-route-handler";
import { availableCandidates } from "./team-availability";

const RRF_K = 60;

const aiReschedulerCreateSchema = z.object({
  bookingUid: z.string().min(3),
  naturalLanguagePrompt: z.string().trim().min(5).max(1000),
  timezone: z.string().trim().min(2).max(80).refine(validTimezone, "Unknown IANA time zone"),
  candidateSlots: z
    .array(
      z.object({
        slotIso: z.string().datetime(),
        lexicalRank: z.number().int().min(1),
        semanticRank: z.number().int().min(1),
      })
    )
    .min(1)
    .max(100)
    .refine(
      (slots) => new Set(slots.map((s) => Date.parse(s.slotIso))).size === slots.length,
      "Duplicate candidate instant"
    ),
  idempotencyKey: z.string().min(4).optional(),
  queryNodes: z.array(z.string()).optional(),
  queryEdges: z.array(z.object({ from: z.string(), to: z.string() })).optional(),
});

const aiReschedulerUpdateSchema = z.object({
  id: z.string().min(1),
  expectedVersion: z.number().int().min(1),
  status: z.enum(["ACTIVE", "REJECTED", "DEGRADED_FALLBACK"]).optional(),
});

type AiReschedulerCreateInput = z.infer<typeof aiReschedulerCreateSchema>;
type AiReschedulerUpdateInput = z.infer<typeof aiReschedulerUpdateSchema>;

interface AiReschedulerPrismaDeps {
  transaction?: PrismaTransaction;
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

function validTimezone(zone: string) {
  try {
    new Intl.DateTimeFormat("en", { timeZone: zone });
    return !/^[+-]/.test(zone);
  } catch {
    return false;
  }
}
function needsClarification(slots: AiReschedulerCreateInput["candidateSlots"], timeZone: string) {
  const format = new Intl.DateTimeFormat("en-GB", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  });
  const local = slots.map((s) => format.format(new Date(s.slotIso)));
  return new Set(local).size !== local.length;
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
    .sort((a, b) => b.rrfScore - a.rrfScore || Date.parse(a.slotIso) - Date.parse(b.slotIso));

  const best = rankedSlots[0];
  return {
    bestSlotIso: best.slotIso,
    bestRrfScore: best.rrfScore,
    rankedSlots,
  };
}

function proposal(input: AiReschedulerCreateInput, tenant: string, signingSecret: string, degraded: boolean) {
  const ranking = rankCandidateSlotsByRrf(input.candidateSlots);
  const sanitizedPrompt = redactPromptPii(input.naturalLanguagePrompt);
  const queryDigest = createHmac("sha256", signingSecret)
    .update(
      `${tenant}:${input.bookingUid}:${input.timezone}:${sanitizedPrompt}:${ranking.bestSlotIso}`,
      "utf8"
    )
    .digest("hex");

  return {
    bookingUid: input.bookingUid,
    timezone: input.timezone,
    approvalState: needsClarification(input.candidateSlots, input.timezone)
      ? "CLARIFY_TIME"
      : "NEEDS_APPROVAL",
    candidateCount: input.candidateSlots.length,
    bestSlotIso: ranking.bestSlotIso,
    bestRrfScore: ranking.bestRrfScore,
    rankedSlots: ranking.rankedSlots,
    queryDigest,
    degradedFallback: degraded,
  };
}
function createAiReschedulerPrismaRouteHandlers(deps: AiReschedulerPrismaDeps) {
  class DecisionRepository extends PrismaAlcalenStateRepository {
    override async createOrDeduplicate(
      params: Parameters<PrismaAlcalenStateRepository["createOrDeduplicate"]>[0]
    ) {
      const result = await super.createOrDeduplicate(params);
      if (result.deduplicated && params.tenantId.startsWith("team-")) {
        const previous = JSON.parse(result.record.payloadJson);
        if (
          !previous.availabilityProof ||
          result.record.status === "REJECTED" ||
          !params.prepare ||
          previous.availabilityProof !== (await params.prepare()).availabilityProof
        )
          throw new AlcalenDomainInvariantError(
            409,
            "RESCHEDULE_STALE",
            "Refresh this proposal before retrying"
          );
      }
      return result;
    }
    override async updateWithOptimisticLock(
      params: Parameters<PrismaAlcalenStateRepository["updateWithOptimisticLock"]>[0]
    ) {
      const row = await this.findActiveById(params.tenantId, params.id);
      if (!row) return { updated: false, reason: "NOT_FOUND" } as const;
      if (row.version !== params.expectedVersion || row.status === "REJECTED")
        return { updated: false, reason: "VERSION_CONFLICT" } as const;
      if (params.status === "REJECTED")
        return super.updateWithOptimisticLock({
          ...params,
          payload: {
            approvalState: "REJECTED",
            rankedSlots: [],
            candidateCount: 0,
            bestSlotIso: null,
            bestRrfScore: null,
          },
        });
      return super.updateWithOptimisticLock(params);
    }
  }
  const repository = new DecisionRepository(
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
    computeDomainPayload: (input, actor, degraded) =>
      proposal(input, actor.tenantId, deps.signingSecret, degraded),
    prepareCreate: async (input, actor, payload) => {
      if (!actor.tenantId.startsWith("team-")) return { ...payload, availabilityBasis: "UNVERIFIED" };
      if (!deps.transaction) throw Error("Availability requires a transaction");
      const { slots, sourceStart, durationMs, hostId } = await availableCandidates(
        deps.transaction,
        actor,
        input
      );
      const data = proposal(
        { ...input, candidateSlots: slots },
        actor.tenantId,
        deps.signingSecret,
        payload.degradedFallback === true
      );
      const availabilityProof = createHmac("sha256", deps.signingSecret)
        .update(
          JSON.stringify([
            actor.tenantId,
            actor.actorId,
            data.queryDigest,
            hostId,
            sourceStart,
            durationMs,
            data.rankedSlots,
          ])
        )
        .digest("hex");
      return { ...data, sourceStart, durationMs, availabilityBasis: "TEAM_RECORDS", availabilityProof };
    },
  });
}

export {
  needsClarification,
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
