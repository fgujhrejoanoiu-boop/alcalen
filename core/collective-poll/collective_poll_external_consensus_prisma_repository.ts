import { createHash, createHmac } from "node:crypto";
import { z } from "zod";
import type { AlcalenRole, GuardDecision } from "../../apps/api/v2/src/modules/alcalen/alcalen-auth";
import type { AlcalenBatch14PrismaClient } from "../../apps/api/v2/src/modules/alcalen/alcalen-prisma-types";
import type {
  TenantCircuitBreaker,
  TenantTokenBucketLimiter,
} from "../../apps/api/v2/src/modules/alcalen/alcalen-resilience";
import {
  createAlcalenFeatureRouteHandlers,
  PrismaAlcalenStateRepository,
} from "../../apps/api/v2/src/modules/alcalen/alcalen-route-handler";

const pollSlotVoteSchema = z.object({
  slotIso: z.string().datetime(),
  yesVotes: z.number().int().min(0),
  ifNeedBeVotes: z.number().int().min(0).default(0),
  noVotes: z.number().int().min(0).default(0),
});

const collectivePollConsensusCreateSchema = z
  .object({
    pollTitle: z.string().min(2).max(160),
    organizerUserId: z.string().min(2).max(128),
    requiredQuorum: z.number().int().min(1).max(200),
    externalParticipantCount: z.number().int().min(1).max(200),
    candidateSlots: z.array(pollSlotVoteSchema).min(1).max(30),
    autoBookOnQuorum: z.boolean().default(true),
    deadlineIso: z.string().datetime(),
    idempotencyKey: z.string().min(4).optional(),
    pollNodes: z.array(z.string()).optional(),
    pollEdges: z.array(z.object({ from: z.string(), to: z.string() })).optional(),
  })
  .refine(
    (v) =>
      v.requiredQuorum <= v.externalParticipantCount &&
      new Set(v.candidateSlots.map((slot) => Date.parse(slot.slotIso))).size === v.candidateSlots.length &&
      v.candidateSlots.every(
        (slot) =>
          Date.parse(slot.slotIso) > Date.parse(v.deadlineIso) &&
          slot.yesVotes + slot.ifNeedBeVotes + slot.noVotes <= v.externalParticipantCount
      ),
    "Invalid poll deadline, slots or votes"
  );
const collectivePollConsensusUpdateSchema = z.object({
  id: z.string().min(1),
  expectedVersion: z.number().int().min(1),
  status: z.enum(["ACTIVE", "CLOSED", "DEGRADED_FALLBACK"]).optional(),
  autoBookOnQuorum: z.never().optional(),
});

type CollectivePollConsensusCreateInput = z.infer<typeof collectivePollConsensusCreateSchema>;
type CollectivePollConsensusUpdateInput = z.infer<typeof collectivePollConsensusUpdateSchema>;

interface CollectivePollConsensusPrismaDeps {
  prisma: Pick<AlcalenBatch14PrismaClient, "alcalenCollectivePollConsensusF66" | "alcalenUsageLedger">;
  resolveAuth: (req: {
    headers: Record<string, string | string[] | undefined>;
    requestedTenantId?: string;
    requiredRoles?: readonly AlcalenRole[];
  }) => Promise<GuardDecision>;
  signingSecret: string;
  circuitBreaker?: TenantCircuitBreaker;
  rateLimiter?: TenantTokenBucketLimiter;
}

interface PollConsensusEvaluation {
  winningSlotIso: string;
  winningScore: number;
  quorumSatisfied: boolean;
  pollBallotDigest: string;
  consensusSignature: string;
}

function evaluateCollectivePollConsensus(
  tenantId: string,
  input: CollectivePollConsensusCreateInput,
  signingSecret: string
): PollConsensusEvaluation {
  let winningSlot = input.candidateSlots[0];
  let bestScore = Number.NEGATIVE_INFINITY;

  for (const slot of input.candidateSlots) {
    const score = slot.yesVotes * 2 + slot.ifNeedBeVotes - slot.noVotes;
    if (
      score > bestScore ||
      (score === bestScore && Date.parse(slot.slotIso) < Date.parse(winningSlot.slotIso))
    ) {
      bestScore = score;
      winningSlot = slot;
    }
  }

  const quorumSatisfied = winningSlot.yesVotes >= input.requiredQuorum;
  const canonical = JSON.stringify([
    tenantId,
    input.organizerUserId,
    input.pollTitle,
    input.requiredQuorum,
    input.externalParticipantCount,
    input.deadlineIso,
    input.candidateSlots.slice().sort((a, b) => Date.parse(a.slotIso) - Date.parse(b.slotIso)),
  ]);
  const pollBallotDigest = createHash("sha256").update(canonical).digest("hex");
  const consensusSignature = createHmac("sha256", signingSecret).update(pollBallotDigest).digest("hex");

  return {
    winningSlotIso: winningSlot.slotIso,
    winningScore: bestScore,
    quorumSatisfied,
    pollBallotDigest,
    consensusSignature,
  };
}

function buildCollectivePollPayload(
  input: CollectivePollConsensusCreateInput,
  tenantId: string,
  signingSecret: string,
  degraded: boolean
): Record<string, unknown> {
  const evaluation = evaluateCollectivePollConsensus(tenantId, input, signingSecret);
  return {
    contractVersion: "internal.core.v1",
    featureId: "R18-F66",
    pollTitle: input.pollTitle,
    organizerUserId: input.organizerUserId,
    requiredQuorum: input.requiredQuorum,
    externalParticipantCount: input.externalParticipantCount,
    candidateSlotCount: input.candidateSlots.length,
    autoBookOnQuorum: input.autoBookOnQuorum,
    deadlineIso: input.deadlineIso,
    winningSlotIso: evaluation.winningSlotIso,
    winningScore: evaluation.winningScore,
    quorumSatisfied: evaluation.quorumSatisfied,
    pollBallotDigest: evaluation.pollBallotDigest,
    consensusSignature: evaluation.consensusSignature,
    degradedFallback: degraded,
  };
}

function createCollectivePollConsensusPrismaRouteHandlers(deps: CollectivePollConsensusPrismaDeps) {
  class DecisionRepository extends PrismaAlcalenStateRepository {
    override async updateWithOptimisticLock(
      params: Parameters<PrismaAlcalenStateRepository["updateWithOptimisticLock"]>[0]
    ) {
      const row = await this.findActiveById(params.tenantId, params.id);
      if (!row) return { updated: false, reason: "NOT_FOUND" } as const;
      if (row.version !== params.expectedVersion || row.status === "CLOSED")
        return { updated: false, reason: "VERSION_CONFLICT" } as const;
      if (params.status === "CLOSED")
        return super.updateWithOptimisticLock({
          ...params,
          payload: {
            winningSlotIso: null,
            winningScore: 0,
            quorumSatisfied: false,
            autoBookOnQuorum: false,
            consensusSignature: null,
            pollBallotDigest: null,
          },
        });
      return super.updateWithOptimisticLock(params);
    }
  }
  const repository = new DecisionRepository(
    "R18-F66",
    deps.prisma.alcalenCollectivePollConsensusF66,
    deps.prisma.alcalenUsageLedger
  );

  return createAlcalenFeatureRouteHandlers({
    featureId: "R18-F66",
    eventType: "com.meridian.r18.collective_poll_external_consensus.v1",
    routePath: "/api/v2/alcalen/collective-poll-external-consensus",
    repository,
    resolveAuth: deps.resolveAuth,
    signingSecret: deps.signingSecret,
    createSchema: collectivePollConsensusCreateSchema,
    updateSchema: collectivePollConsensusUpdateSchema,
    circuitBreaker: deps.circuitBreaker,
    rateLimiter: deps.rateLimiter,
    extractDag: (input) =>
      input.pollNodes && input.pollEdges ? { nodes: input.pollNodes, edges: input.pollEdges } : null,
    computeDomainPayload: (input, actor, degraded) =>
      buildCollectivePollPayload(input, actor.tenantId, deps.signingSecret, degraded),
  });
}

export {
  collectivePollConsensusCreateSchema,
  collectivePollConsensusUpdateSchema,
  createCollectivePollConsensusPrismaRouteHandlers,
  evaluateCollectivePollConsensus,
};
export type {
  CollectivePollConsensusCreateInput,
  CollectivePollConsensusPrismaDeps,
  CollectivePollConsensusUpdateInput,
  PollConsensusEvaluation,
};
