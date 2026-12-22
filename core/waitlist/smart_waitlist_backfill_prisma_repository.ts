import { createHash, createHmac } from "node:crypto";
import { z } from "zod";
import type { AlcalenRole, GuardDecision } from "../../apps/api/v2/src/modules/alcalen/alcalen-auth";
import type { AlcalenBatch11PrismaClient } from "../../apps/api/v2/src/modules/alcalen/alcalen-prisma-types";
import type {
  TenantCircuitBreaker,
  TenantTokenBucketLimiter,
} from "../../apps/api/v2/src/modules/alcalen/alcalen-resilience";
import {
  createAlcalenFeatureRouteHandlers,
  PrismaAlcalenStateRepository,
} from "../../apps/api/v2/src/modules/alcalen/alcalen-route-handler";

const waitlistEntrySchema = z.object({
  contactId: z.string().trim().min(1).max(128),
  priorityScore: z.number().min(0).max(100),
  smsOptInConsent: z.boolean(),
  emailOptInConsent: z.boolean().default(false),
});

const smartWaitlistBackfillCreateSchema = z.object({
  cancelledSlotId: z.string().trim().min(1).max(128),
  waitlistEntries: z
    .array(waitlistEntrySchema)
    .min(1)
    .max(500)
    .refine(
      (entries) => new Set(entries.map((e) => e.contactId)).size === entries.length,
      "Duplicate waitlist contact"
    ),
  offerExpiresAt: z.string().datetime().optional(),
  claimLatencySec: z.number().int().min(0).max(3600).default(18),
  r25BlastChannel: z.enum(["sms_and_email", "sms_only", "email_only"]).default("sms_and_email"),
  r03WebhookTopic: z.string().min(1).max(128).default("r03.waitlist.backfill.v1"),
  r38ScoringModel: z.string().min(1).max(128).default("r38.priority_fill.v1"),
  idempotencyKey: z.string().min(4).optional(),
  waitlistNodes: z.array(z.string()).optional(),
  waitlistEdges: z.array(z.object({ from: z.string(), to: z.string() })).optional(),
});

const smartWaitlistBackfillUpdateSchema = z.object({
  id: z.string().min(1),
  expectedVersion: z.number().int().min(1),
  status: z.enum(["ACTIVE", "CLAIMED", "EXPIRED", "CANCELLED"]).optional(),
  claimLatencySec: z.number().int().min(0).max(3600).optional(),
  claimedByContactId: z.string().min(1).max(128).optional(),
});

type WaitlistEntryInput = z.infer<typeof waitlistEntrySchema>;
type SmartWaitlistBackfillCreateInput = z.infer<typeof smartWaitlistBackfillCreateSchema>;
type SmartWaitlistBackfillUpdateInput = z.infer<typeof smartWaitlistBackfillUpdateSchema>;

interface SmartWaitlistBackfillPrismaDeps {
  reserveSlot: (tenantId: string, slot: string) => Promise<boolean>;
  prisma: Pick<AlcalenBatch11PrismaClient, "alcalenSmartWaitlistBackfillF54" | "alcalenUsageLedger">;
  resolveAuth: (req: {
    headers: Record<string, string | string[] | undefined>;
    requestedTenantId?: string;
    requiredRoles?: readonly AlcalenRole[];
  }) => Promise<GuardDecision>;
  signingSecret: string;
  circuitBreaker?: TenantCircuitBreaker;
  rateLimiter?: TenantTokenBucketLimiter;
}

interface RankedWaitlistCandidate {
  contactId: string;
  priorityScore: number;
  rank: number;
  smsOptInConsent: boolean;
  emailOptInConsent: boolean;
  dispatchChannels: Array<"sms" | "email">;
}

interface WaitlistBackfillPlan {
  rankedCandidates: RankedWaitlistCandidate[];
  smsEligibleContactIds: string[];
  emailEligibleContactIds: string[];
  smsExcludedContactIds: string[];
  topCandidateContactId: string | null;
  atomicClaimLockToken: string;
  claimLatencySec: number;
  slaWithin60sClaim: boolean;
  consentEnforced: boolean;
  r38ScorerApplied: boolean;
}

function eligibleForChannel(
  list: readonly WaitlistEntryInput[],
  channel: SmartWaitlistBackfillCreateInput["r25BlastChannel"]
) {
  return list.map((entry) => ({
    ...entry,
    smsOptInConsent: entry.smsOptInConsent && channel !== "email_only",
    emailOptInConsent: entry.emailOptInConsent && channel !== "sms_only",
  }));
}
function rankWaitlistBackfillCandidates(
  cancelledSlotId: string,
  entries: readonly WaitlistEntryInput[],
  signingSecret: string,
  claimLatencySec: number
): WaitlistBackfillPlan {
  const rankedCandidates: RankedWaitlistCandidate[] = [...entries]
    .filter((entry) => entry.smsOptInConsent || entry.emailOptInConsent)
    .sort((a, b) => {
      if (b.priorityScore !== a.priorityScore) {
        return b.priorityScore - a.priorityScore;
      }
      return a.contactId.localeCompare(b.contactId);
    })
    .map((entry, index) => {
      const dispatchChannels: Array<"sms" | "email"> = [];
      if (entry.smsOptInConsent) {
        dispatchChannels.push("sms");
      }
      if (entry.emailOptInConsent) {
        dispatchChannels.push("email");
      }
      return {
        contactId: entry.contactId,
        priorityScore: entry.priorityScore,
        rank: index + 1,
        smsOptInConsent: entry.smsOptInConsent,
        emailOptInConsent: entry.emailOptInConsent,
        dispatchChannels,
      };
    });

  const smsEligibleContactIds = rankedCandidates
    .filter((candidate) => candidate.smsOptInConsent)
    .map((candidate) => candidate.contactId);

  const emailEligibleContactIds = rankedCandidates
    .filter((candidate) => candidate.emailOptInConsent)
    .map((candidate) => candidate.contactId);

  const smsExcludedContactIds = entries
    .filter((entry) => !entry.smsOptInConsent)
    .map((entry) => entry.contactId);

  const topCandidate = rankedCandidates[0] ?? null;
  const topCandidateContactId = topCandidate ? topCandidate.contactId : null;

  const atomicClaimLockToken = createHmac("sha256", signingSecret)
    .update(`${cancelledSlotId}|${topCandidateContactId ?? "none"}|${rankedCandidates.length}`)
    .digest("hex");

  return {
    rankedCandidates,
    smsEligibleContactIds,
    emailEligibleContactIds,
    smsExcludedContactIds,
    topCandidateContactId,
    atomicClaimLockToken,
    claimLatencySec,
    slaWithin60sClaim: claimLatencySec < 60,
    consentEnforced: true,
    r38ScorerApplied: false,
  };
}

// All contenders for a tenant and slot serialize in the same write transaction.
// Use a separate read after locking to see the prior committed winner under READ COMMITTED.
async function reserveWaitlistSlot(
  transaction: import("@calcom/prisma").PrismaTransaction,
  tenantId: string,
  slot: string
) {
  const key = JSON.stringify(["waitlist-v1", tenantId, slot]);
  await transaction.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${key},0))`;
  if (tenantId.startsWith("team-")) {
    if (!/^team-[1-9]\d{0,9}$/.test(tenantId)) return false;
    const booking = await transaction.$queryRaw<
      { id: number }[]
    >`SELECT b.id FROM "Booking" b JOIN "EventType" e ON e.id=b."eventTypeId"
 WHERE b.uid=${slot} AND e."teamId"=${Number(tenantId.slice(5))} AND b.status='cancelled'
 AND b."startTime">clock_timestamp() AT TIME ZONE 'UTC' AND b."endTime">b."startTime" FOR UPDATE OF b FOR SHARE OF e`;
    if (!booking.length) return false;
  }
  // Hiding a redeemed offer must never create a second entitlement to the same slot.
  const rows = await transaction.$queryRaw<
    { id: string }[]
  >`SELECT id FROM "alcalen_smart_waitlist_backfills_f54" WHERE "tenantId"=${tenantId} AND (status='CLAIMED' OR (status='DELETED' AND "payloadJson"::jsonb->>'claimedByContactId' IS NOT NULL)) AND "payloadJson"::jsonb->>'cancelledSlotId'=${slot} LIMIT 1`;
  return rows.length === 0;
}
function createSmartWaitlistBackfillPrismaRouteHandlers(deps: SmartWaitlistBackfillPrismaDeps) {
  class ClaimRepository extends PrismaAlcalenStateRepository {
    override async updateWithOptimisticLock(
      params: Parameters<PrismaAlcalenStateRepository["updateWithOptimisticLock"]>[0]
    ) {
      const current = await this.findActiveById(params.tenantId, params.id);
      if (!current) return { updated: false, reason: "NOT_FOUND" } as const;
      const conflict = { updated: false, reason: "VERSION_CONFLICT" } as const;
      if (current.version !== params.expectedVersion || current.status !== "ACTIVE") return conflict;
      const candidate = params.payload.claimedByContactId;
      if (params.status === "CLAIMED") {
        const plan = JSON.parse(current.payloadJson);
        if (
          !candidate ||
          !plan.rankedCandidates.some(
            (c: RankedWaitlistCandidate) => c.contactId === candidate && c.dispatchChannels.length > 0
          )
        )
          return conflict;
        const expires = Date.parse(plan.offerExpiresAt);
        if (!Number.isFinite(expires) || Date.now() >= expires) return conflict;
        if (!(await deps.reserveSlot(params.tenantId, plan.cancelledSlotId)) || Date.now() >= expires)
          return conflict;
      } else if (candidate !== undefined) return conflict;
      const latency = params.payload.claimLatencySec;
      return super.updateWithOptimisticLock({
        ...params,
        payload: {
          ...params.payload,
          ...(typeof latency === "number" ? { slaWithin60sClaim: latency < 60 } : {}),
        },
      });
    }
  }
  const repository = new ClaimRepository(
    "R18-F54",
    deps.prisma.alcalenSmartWaitlistBackfillF54,
    deps.prisma.alcalenUsageLedger
  );

  return createAlcalenFeatureRouteHandlers<
    SmartWaitlistBackfillCreateInput,
    SmartWaitlistBackfillUpdateInput
  >({
    featureId: "R18-F54",
    eventType: "com.meridian.r18.smart_waitlist_cancellation_backfill.v1",
    routePath: "/api/v2/alcalen/smart-waitlist-cancellation-backfill",
    repository,
    resolveAuth: deps.resolveAuth,
    signingSecret: deps.signingSecret,
    createSchema: smartWaitlistBackfillCreateSchema,
    updateSchema: smartWaitlistBackfillUpdateSchema,
    circuitBreaker: deps.circuitBreaker,
    rateLimiter: deps.rateLimiter,
    extractDag: (input) =>
      input.waitlistNodes && input.waitlistEdges
        ? { nodes: input.waitlistNodes, edges: input.waitlistEdges }
        : null,
    computeDomainPayload: (input, actor) => {
      const plan = rankWaitlistBackfillCandidates(
        JSON.stringify([actor.tenantId, input.cancelledSlotId]),
        eligibleForChannel(input.waitlistEntries, input.r25BlastChannel),
        deps.signingSecret,
        input.claimLatencySec
      );
      const queueDigest = createHash("sha256")
        .update(
          `${input.cancelledSlotId}|${plan.smsEligibleContactIds.join(",")}|${plan.atomicClaimLockToken}`
        )
        .digest("hex");

      return {
        cancelledSlotId: input.cancelledSlotId,
        offerExpiresAt: new Date(
          Math.min(
            Date.now() + 900000,
            input.offerExpiresAt ? Date.parse(input.offerExpiresAt) : Number.POSITIVE_INFINITY
          )
        ).toISOString(),
        r25BlastChannel: input.r25BlastChannel,
        r03WebhookTopic: input.r03WebhookTopic,
        r38ScoringModel: input.r38ScoringModel,
        rankedCandidates: plan.rankedCandidates,
        smsEligibleContactIds: plan.smsEligibleContactIds,
        emailEligibleContactIds: plan.emailEligibleContactIds,
        smsExcludedContactIds: plan.smsExcludedContactIds,
        topCandidateContactId: plan.topCandidateContactId,
        atomicClaimLockToken: plan.atomicClaimLockToken,
        claimLatencySec: plan.claimLatencySec,
        slaWithin60sClaim: plan.slaWithin60sClaim,
        consentEnforced: plan.consentEnforced,
        r38ScorerApplied: plan.r38ScorerApplied,
        queueDigest,
      };
    },
  });
}

export {
  reserveWaitlistSlot,
  createSmartWaitlistBackfillPrismaRouteHandlers,
  eligibleForChannel,
  rankWaitlistBackfillCandidates,
  smartWaitlistBackfillCreateSchema,
  smartWaitlistBackfillUpdateSchema,
};
export type {
  RankedWaitlistCandidate,
  SmartWaitlistBackfillCreateInput,
  SmartWaitlistBackfillPrismaDeps,
  SmartWaitlistBackfillUpdateInput,
  WaitlistBackfillPlan,
  WaitlistEntryInput,
};
