import { createHmac } from "node:crypto";
import { z } from "zod";
import type { AlcalenRole, GuardDecision } from "../../apps/api/v2/src/modules/alcalen/alcalen-auth";
import type { AlcalenBatch13PrismaClient } from "../../apps/api/v2/src/modules/alcalen/alcalen-prisma-types";
import type {
  TenantCircuitBreaker,
  TenantTokenBucketLimiter,
} from "../../apps/api/v2/src/modules/alcalen/alcalen-resilience";
import {
  createAlcalenFeatureRouteHandlers,
  PrismaAlcalenStateRepository,
} from "../../apps/api/v2/src/modules/alcalen/alcalen-route-handler";

const BOOKING_SHIELD_FEATURE_ID = "R18-F63";
const BOOKING_SHIELD_EVENT_TYPE = "com.meridian.r18.spam_fake_email_bot_booking_shield.v1";
const BOOKING_SHIELD_ROUTE_PATH = "/api/v2/alcalen/spam-fake-email-bot-booking-shield";
const BOOKING_SHIELD_CONTRACT_VERSION = "internal.core.v1";

const spamBotBookingShieldCreateSchema = z.object({
  bookingAttemptId: z.string().min(2).max(128),
  inviteeEmail: z.string().email().max(180),
  clientIpHash: z.string().regex(/^[a-zA-Z0-9:_-]{8,128}$/),
  disposableDomainDetected: z.boolean().default(false),
  mxRecordValid: z.boolean().default(false),
  turnstileScore: z.number().min(0).max(1).default(0),
  velocityPerMinute: z.number().int().safe().min(0).default(1),
  honeypotTriggered: z.boolean().default(false),
  idempotencyKey: z.string().min(4).optional(),
  shieldNodes: z.array(z.string()).optional(),
  shieldEdges: z.array(z.object({ from: z.string(), to: z.string() })).optional(),
});

const spamBotBookingShieldUpdateSchema = z.object({
  id: z.string().min(1),
  expectedVersion: z.number().int().min(1),
  status: z.enum(["ACTIVE", "BLOCKED", "CHALLENGED", "DEGRADED_FALLBACK"]).optional(),
  turnstileScore: z.never().optional(),
});

type BookingShieldVerdict = "ALLOW" | "CHALLENGE" | "BLOCK";
type SpamBotBookingShieldCreateInput = z.infer<typeof spamBotBookingShieldCreateSchema>;
type SpamBotBookingShieldUpdateInput = z.infer<typeof spamBotBookingShieldUpdateSchema>;

interface SpamBotBookingShieldPrismaDeps {
  prisma: Pick<AlcalenBatch13PrismaClient, "alcalenSpamBotBookingShieldF63" | "alcalenUsageLedger">;
  resolveAuth: (req: {
    headers: Record<string, string | string[] | undefined>;
    requestedTenantId?: string;
    requiredRoles?: readonly AlcalenRole[];
  }) => Promise<GuardDecision>;
  signingSecret: string;
  circuitBreaker?: TenantCircuitBreaker;
  rateLimiter?: TenantTokenBucketLimiter;
}

interface BookingShieldRiskEvaluation {
  riskScore: number;
  verdict: BookingShieldVerdict;
  emailDomainHash: string;
  shieldProofDigest: string;
  zeroPiiAuditSummary: string;
}

function evaluateBookingShieldRisk(input: {
  tenantId: string;
  bookingAttemptId: string;
  inviteeEmail: string;
  clientIpHash: string;
  disposableDomainDetected: boolean;
  mxRecordValid: boolean;
  turnstileScore: number;
  velocityPerMinute: number;
  honeypotTriggered: boolean;
  signingSecret: string;
}): BookingShieldRiskEvaluation {
  let rawScore = 0;
  if (input.disposableDomainDetected) {
    rawScore += 45;
  }
  if (!input.mxRecordValid) {
    rawScore += 35;
  }
  if (input.honeypotTriggered) {
    rawScore += 60;
  }

  const boundedTurnstile = Math.max(0, Math.min(1, input.turnstileScore));
  rawScore += Math.round((1 - boundedTurnstile) * 40);

  if (input.velocityPerMinute >= 10) {
    rawScore += 30;
  } else if (input.velocityPerMinute >= 5) {
    rawScore += 15;
  }

  const riskScore = Math.max(0, Math.min(100, rawScore));

  let verdict: BookingShieldVerdict = "ALLOW";
  if (input.honeypotTriggered || riskScore >= 70) {
    verdict = "BLOCK";
  } else if (riskScore >= 35) {
    verdict = "CHALLENGE";
  }

  const atIndex = input.inviteeEmail.lastIndexOf("@");
  const emailDomain = atIndex >= 0 ? input.inviteeEmail.slice(atIndex + 1).toLowerCase() : "unknown";
  const emailDomainHash = createHmac("sha256", input.signingSecret)
    .update(`${input.tenantId}|${emailDomain}`)
    .digest("hex");

  const canonical = `${input.tenantId}|${input.bookingAttemptId}|${emailDomainHash}|${input.clientIpHash}|${riskScore}|${verdict}`;
  const shieldProofDigest = createHmac("sha256", input.signingSecret).update(canonical).digest("hex");
  const zeroPiiAuditSummary = `attempt=${input.bookingAttemptId} domainHash=${emailDomainHash.slice(0, 12)} ipHash=${input.clientIpHash.slice(0, 12)} risk=${riskScore} verdict=${verdict}`;

  return {
    riskScore,
    verdict,
    emailDomainHash,
    shieldProofDigest,
    zeroPiiAuditSummary,
  };
}

function createSpamBotBookingShieldPrismaRouteHandlers(deps: SpamBotBookingShieldPrismaDeps) {
  class LifecycleRepository extends PrismaAlcalenStateRepository {
    override async updateWithOptimisticLock(
      params: Parameters<PrismaAlcalenStateRepository["updateWithOptimisticLock"]>[0]
    ) {
      const row = await this.findActiveById(params.tenantId, params.id);
      if (!row) return { updated: false, reason: "NOT_FOUND" } as const;
      const conflict = { updated: false, reason: "VERSION_CONFLICT" } as const;
      if (row.version !== params.expectedVersion) return conflict;
      if (row.status === "BLOCKED" || (row.status === "CHALLENGED" && params.status === "ACTIVE"))
        return conflict;
      if (params.status === "BLOCKED" || params.status === "CHALLENGED")
        return super.updateWithOptimisticLock({
          ...params,
          payload: {
            verdict: params.status === "BLOCKED" ? "BLOCK" : "CHALLENGE",
            shieldProofDigest: null,
            zeroPiiAuditSummary: null,
            bookingAuthorized: false,
          },
        });
      return super.updateWithOptimisticLock(params);
    }
  }
  const repository = new LifecycleRepository(
    BOOKING_SHIELD_FEATURE_ID,
    deps.prisma.alcalenSpamBotBookingShieldF63,
    deps.prisma.alcalenUsageLedger
  );

  return createAlcalenFeatureRouteHandlers<SpamBotBookingShieldCreateInput, SpamBotBookingShieldUpdateInput>({
    featureId: BOOKING_SHIELD_FEATURE_ID,
    eventType: BOOKING_SHIELD_EVENT_TYPE,
    routePath: BOOKING_SHIELD_ROUTE_PATH,
    repository,
    resolveAuth: deps.resolveAuth,
    signingSecret: deps.signingSecret,
    createSchema: spamBotBookingShieldCreateSchema,
    updateSchema: spamBotBookingShieldUpdateSchema,
    circuitBreaker: deps.circuitBreaker,
    rateLimiter: deps.rateLimiter,
    extractDag: (input) =>
      input.shieldNodes && input.shieldEdges ? { nodes: input.shieldNodes, edges: input.shieldEdges } : null,
    computeDomainPayload: (input, actor) => {
      const evaluation = evaluateBookingShieldRisk({
        tenantId: actor.tenantId,
        bookingAttemptId: input.bookingAttemptId,
        inviteeEmail: input.inviteeEmail,
        clientIpHash: input.clientIpHash,
        disposableDomainDetected: input.disposableDomainDetected,
        mxRecordValid: input.mxRecordValid,
        turnstileScore: input.turnstileScore,
        velocityPerMinute: input.velocityPerMinute,
        honeypotTriggered: input.honeypotTriggered,
        signingSecret: deps.signingSecret,
      });

      return {
        contractVersion: BOOKING_SHIELD_CONTRACT_VERSION,
        bookingAttemptId: input.bookingAttemptId,
        clientIpHash: input.clientIpHash,
        disposableDomainDetected: input.disposableDomainDetected,
        mxRecordValid: input.mxRecordValid,
        turnstileScore: input.turnstileScore,
        velocityPerMinute: input.velocityPerMinute,
        honeypotTriggered: input.honeypotTriggered,
        riskScore: evaluation.riskScore,
        verdict: evaluation.verdict,
        bookingAuthorized: false,
        emailDomainHash: evaluation.emailDomainHash,
        shieldProofDigest: evaluation.shieldProofDigest,
        zeroPiiAuditSummary: evaluation.zeroPiiAuditSummary,
      };
    },
  });
}

export {
  BOOKING_SHIELD_CONTRACT_VERSION,
  BOOKING_SHIELD_EVENT_TYPE,
  BOOKING_SHIELD_FEATURE_ID,
  BOOKING_SHIELD_ROUTE_PATH,
  createSpamBotBookingShieldPrismaRouteHandlers,
  evaluateBookingShieldRisk,
  spamBotBookingShieldCreateSchema,
  spamBotBookingShieldUpdateSchema,
};
export type {
  BookingShieldRiskEvaluation,
  BookingShieldVerdict,
  SpamBotBookingShieldCreateInput,
  SpamBotBookingShieldPrismaDeps,
  SpamBotBookingShieldUpdateInput,
};
