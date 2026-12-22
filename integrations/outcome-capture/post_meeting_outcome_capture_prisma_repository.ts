import { createHash, createHmac } from "node:crypto";
import { z } from "zod";
import type { AlcalenRole, GuardDecision } from "../../apps/api/v2/src/modules/alcalen/alcalen-auth";
import type { AlcalenBatch16PrismaClient } from "../../apps/api/v2/src/modules/alcalen/alcalen-prisma-types";
import type {
  TenantCircuitBreaker,
  TenantTokenBucketLimiter,
} from "../../apps/api/v2/src/modules/alcalen/alcalen-resilience";
import {
  isHttpsSafeUrl,
  verifyHmacSignature,
} from "../../apps/api/v2/src/modules/alcalen/alcalen-resilience";
import {
  AlcalenDomainInvariantError,
  createAlcalenFeatureRouteHandlers,
  PrismaAlcalenStateRepository,
} from "../../apps/api/v2/src/modules/alcalen/alcalen-route-handler";

const AUTO_DISPOSITION_TAGS = ["QUALIFIED", "FOLLOW_UP", "NO_SHOW", "DISQUALIFIED", "CLOSED_WON"] as const;

const postMeetingOutcomeCreateSchema = z.object({
  bookingId: z.string().min(3),
  r10RecapId: z.string().min(3),
  r26DealId: z.string().min(3),
  r04TranscriptAvailable: z.boolean().default(false),
  recordingConsentVerified: z.boolean(),
  autoDispositionTag: z.enum(AUTO_DISPOSITION_TAGS),
  autoLoggedRatePct: z.number().min(0).max(100).default(85),
  crmWebhookUrl: z
    .string()
    .url()
    .max(2048)
    .refine((v) => {
      try {
        const u = new URL(v);
        return !u.search && !u.hash && !u.username && !u.password;
      } catch {
        return false;
      }
    }, "Invalid CRM destination")
    .optional(),
  idempotencyKey: z.string().min(4).optional(),
  outcomeNodes: z.array(z.string()).optional(),
  outcomeEdges: z.array(z.object({ from: z.string(), to: z.string() })).optional(),
});

const postMeetingOutcomeUpdateSchema = z.object({
  id: z.string().min(1),
  expectedVersion: z.number().int().min(1),
  status: z.enum(["ACTIVE", "REVOKED", "DEGRADED_FALLBACK"]).optional(),
  autoDispositionTag: z.never().optional(),
  autoLoggedRatePct: z.never().optional(),
});

type PostMeetingOutcomeCreateInput = z.infer<typeof postMeetingOutcomeCreateSchema>;
type PostMeetingOutcomeUpdateInput = z.infer<typeof postMeetingOutcomeUpdateSchema>;

interface PostMeetingOutcomeCapturePrismaDeps {
  prisma: Pick<AlcalenBatch16PrismaClient, "alcalenOutcomeCaptureF77" | "alcalenUsageLedger">;
  resolveAuth: (req: {
    headers: Record<string, string | string[] | undefined>;
    requestedTenantId?: string;
    requiredRoles?: readonly AlcalenRole[];
  }) => Promise<GuardDecision>;
  signingSecret: string;
  circuitBreaker?: TenantCircuitBreaker;
  rateLimiter?: TenantTokenBucketLimiter;
}

interface OutcomeCaptureEvaluation {
  fallbackEmailTriggered: boolean;
  autoLogSlaMet: boolean;
  outcomeDigest: string;
  webhookSignature: string;
}

function evaluateOutcomeCapture(
  tenantId: string,
  input: PostMeetingOutcomeCreateInput,
  signingSecret: string
): OutcomeCaptureEvaluation {
  if (!input.recordingConsentVerified) {
    throw new AlcalenDomainInvariantError(
      403,
      "RECORDING_CONSENT_REQUIRED",
      "Consent-gated recap requires verified recording consent"
    );
  }
  if (input.crmWebhookUrl !== undefined && !isHttpsSafeUrl(input.crmWebhookUrl)) {
    throw new AlcalenDomainInvariantError(
      400,
      "UNSAFE_WEBHOOK_URL",
      "CRM webhook URL must use HTTPS and cannot target private, link-local, or loopback addresses"
    );
  }

  const fallbackEmailTriggered = !input.r04TranscriptAvailable;
  const autoLogSlaMet = input.autoLoggedRatePct >= 80;
  const canonical = [
    tenantId,
    input.bookingId,
    input.r10RecapId,
    input.r26DealId,
    String(input.r04TranscriptAvailable),
    String(input.recordingConsentVerified),
    input.autoDispositionTag,
    String(input.autoLoggedRatePct),
    input.crmWebhookUrl ?? "none",
  ].join("|");
  const outcomeDigest = createHash("sha256").update(canonical).digest("hex");
  const webhookSignature = createHmac("sha256", signingSecret).update(outcomeDigest).digest("hex");

  return {
    fallbackEmailTriggered,
    autoLogSlaMet,
    outcomeDigest,
    webhookSignature,
  };
}

function verifyOutcomeWebhookSignature(
  outcomeDigest: string,
  signatureHex: string,
  signingSecret: string
): boolean {
  return verifyHmacSignature(outcomeDigest, signatureHex, signingSecret);
}

function buildOutcomeCapturePayload(
  input: PostMeetingOutcomeCreateInput,
  tenantId: string,
  signingSecret: string,
  degraded: boolean
): Record<string, unknown> {
  const evaluation = evaluateOutcomeCapture(tenantId, input, signingSecret);
  return {
    contractVersion: "internal.core.v1",
    featureId: "R18-F77",
    bookingId: input.bookingId,
    r10RecapId: input.r10RecapId,
    r26DealId: input.r26DealId,
    r04TranscriptAvailable: input.r04TranscriptAvailable,
    recordingConsentVerified: input.recordingConsentVerified,
    autoDispositionTag: input.autoDispositionTag,
    autoLoggedRatePct: input.autoLoggedRatePct,
    crmWebhookUrl: input.crmWebhookUrl ?? null,
    fallbackEmailRequired: evaluation.fallbackEmailTriggered,
    fallbackEmailTriggered: false,
    autoLogSlaMet: evaluation.autoLogSlaMet,
    outcomeDigest: evaluation.outcomeDigest,
    webhookSignature: evaluation.webhookSignature,
    degradedFallback: degraded,
  };
}

function createPostMeetingOutcomeCapturePrismaRouteHandlers(deps: PostMeetingOutcomeCapturePrismaDeps) {
  class DecisionRepository extends PrismaAlcalenStateRepository {
    override async updateWithOptimisticLock(
      params: Parameters<PrismaAlcalenStateRepository["updateWithOptimisticLock"]>[0]
    ) {
      const row = await this.findActiveById(params.tenantId, params.id);
      if (!row) return { updated: false, reason: "NOT_FOUND" } as const;
      if (row.version !== params.expectedVersion || row.status === "REVOKED")
        return { updated: false, reason: "VERSION_CONFLICT" } as const;
      if (params.status === "REVOKED")
        return super.updateWithOptimisticLock({
          ...params,
          payload: {
            bookingId: null,
            r10RecapId: null,
            r26DealId: null,
            crmWebhookUrl: null,
            r04TranscriptAvailable: false,
            recordingConsentVerified: false,
            autoDispositionTag: null,
            fallbackEmailRequired: false,
            outcomeDigest: null,
            webhookSignature: null,
          },
        });
      return super.updateWithOptimisticLock(params);
    }
  }
  const repository = new DecisionRepository(
    "R18-F77",
    deps.prisma.alcalenOutcomeCaptureF77,
    deps.prisma.alcalenUsageLedger
  );

  return createAlcalenFeatureRouteHandlers({
    featureId: "R18-F77",
    eventType: "com.meridian.r18.post_meeting_outcome_capture.v1",
    routePath: "/api/v2/alcalen/post-meeting-outcome-capture",
    repository,
    resolveAuth: deps.resolveAuth,
    signingSecret: deps.signingSecret,
    createSchema: postMeetingOutcomeCreateSchema,
    updateSchema: postMeetingOutcomeUpdateSchema,
    circuitBreaker: deps.circuitBreaker,
    rateLimiter: deps.rateLimiter,
    extractDag: (input) =>
      input.outcomeNodes && input.outcomeEdges
        ? { nodes: input.outcomeNodes, edges: input.outcomeEdges }
        : null,
    computeDomainPayload: (input, actor, degraded) =>
      buildOutcomeCapturePayload(input, actor.tenantId, deps.signingSecret, degraded),
  });
}

export {
  createPostMeetingOutcomeCapturePrismaRouteHandlers,
  evaluateOutcomeCapture,
  postMeetingOutcomeCreateSchema,
  postMeetingOutcomeUpdateSchema,
  verifyOutcomeWebhookSignature,
};
export type {
  OutcomeCaptureEvaluation,
  PostMeetingOutcomeCapturePrismaDeps,
  PostMeetingOutcomeCreateInput,
  PostMeetingOutcomeUpdateInput,
};
