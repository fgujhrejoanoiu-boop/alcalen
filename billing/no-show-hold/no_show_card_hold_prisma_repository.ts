import { createHash, createHmac } from "node:crypto";
import { z } from "zod";
import type { AlcalenRole, GuardDecision } from "../../apps/api/v2/src/modules/alcalen/alcalen-auth";
import type { AlcalenBatch10PrismaClient } from "../../apps/api/v2/src/modules/alcalen/alcalen-prisma-types";
import type {
  TenantCircuitBreaker,
  TenantTokenBucketLimiter,
} from "../../apps/api/v2/src/modules/alcalen/alcalen-resilience";
import {
  createAlcalenFeatureRouteHandlers,
  PrismaAlcalenStateRepository,
} from "../../apps/api/v2/src/modules/alcalen/alcalen-route-handler";

const PCI_TOKEN_PREFIX_REGEX = /^(?:pm|tok|card_tok)_[A-Za-z0-9_-]{4,120}$/;
const SETUP_INTENT_PREFIX_REGEX = /^seti_[A-Za-z0-9_-]{4,120}$/;
const RAW_PAN_DIGITS_REGEX = /\d{13,19}/;
const RAW_CVV_REGEX = /^\d{3,4}$/;
const CURRENCY_CODE_REGEX = /^[A-Z]{3}$/;

const KPI_MIN_CAPTURE_SUCCESS_RATE_PCT = 99.5;
const AUTO_CAPTURE_RISK_THRESHOLD = 0.5;
const IMMEDIATE_CAPTURE_RISK_THRESHOLD = 0.7;

function containsRawCardData(value: string): boolean {
  const collapsed = value.replace(/[\s-]+/g, "");
  return RAW_PAN_DIGITS_REGEX.test(collapsed) || RAW_CVV_REGEX.test(collapsed);
}

const setupIntentIdSchema = z
  .string()
  .min(8)
  .max(128)
  .refine((value) => !containsRawCardData(value), {
    message: "PCI SAQ-A violation: raw PAN or CVV detected in setupIntentId",
  })
  .refine((value) => SETUP_INTENT_PREFIX_REGEX.test(value), {
    message: "setupIntentId must be a valid tokenized Stripe SetupIntent identifier (seti_...)",
  });

const paymentMethodTokenSchema = z
  .string()
  .min(8)
  .max(128)
  .refine((value) => !containsRawCardData(value), {
    message: "PCI SAQ-A violation: raw 13-19 digit PAN or CVV is rejected",
  })
  .refine((value) => PCI_TOKEN_PREFIX_REGEX.test(value), {
    message: "paymentMethodToken must be strictly PCI SAQ-A tokenized (pm_..., tok_..., or card_tok_...)",
  });

const noShowCardHoldCreateSchema = z
  .object({
    setupIntentId: setupIntentIdSchema,
    paymentMethodToken: paymentMethodTokenSchema,
    holdAmountCents: z.number().int().min(50).max(10_000_000),
    currency: z.string().regex(CURRENCY_CODE_REGEX).default("USD"),
    noShowRiskScore: z.number().min(0).max(1),
    captureSuccessRatePct: z.number().min(0).max(100).default(100),
    authExpiresAtIso: z.string().datetime(),
    autoCaptureEnabled: z.boolean().default(false),
    bookingId: z.string().min(1).max(128).optional(),
    r20LedgerRef: z.string().min(1).max(128).optional(),
    idempotencyKey: z.string().min(4).optional(),
    holdNodes: z.array(z.string()).optional(),
    holdEdges: z.array(z.object({ from: z.string(), to: z.string() })).optional(),
  })
  .strict();

const noShowCardHoldUpdateSchema = z.object({
  id: z.string().min(1),
  expectedVersion: z.number().int().min(1),
  status: z.enum(["REAUTH_PENDING", "CANCELLED", "DEGRADED_FALLBACK"]).optional(),
  captureSuccessRatePct: z.never().optional(),
  noShowRiskScore: z.never().optional(),
  authExpiresAtIso: z.never().optional(),
  r20LedgerRef: z.never().optional(),
});

type NoShowCardHoldCreateInput = z.infer<typeof noShowCardHoldCreateSchema>;
type NoShowCardHoldUpdateInput = z.infer<typeof noShowCardHoldUpdateSchema>;

type NoShowCardHoldAction =
  | "REAUTH_REQUIRED"
  | "AUTO_CAPTURE_FEE"
  | "HOLD_WITH_AUTO_CAPTURE_ARMED"
  | "HOLD_ONLY";

interface NoShowCardHoldPolicyDecision {
  authExpired: boolean;
  reAuthReminderRequired: boolean;
  reAuthChannel: "r25_email_reminder" | null;
  kpiCompliant: boolean;
  autoCaptureRecommended: boolean;
  holdAction: NoShowCardHoldAction;
  pciScope: "SAQ_A_TOKENIZED";
}

interface NoShowCardHoldPrismaDeps {
  prisma: Pick<AlcalenBatch10PrismaClient, "alcalenNoShowCardHoldF48" | "alcalenUsageLedger">;
  resolveAuth: (req: {
    headers: Record<string, string | string[] | undefined>;
    requestedTenantId?: string;
    requiredRoles?: readonly AlcalenRole[];
  }) => Promise<GuardDecision>;
  signingSecret: string;
  circuitBreaker?: TenantCircuitBreaker;
  rateLimiter?: TenantTokenBucketLimiter;
}

function evaluateNoShowCardHoldPolicy(
  input: Pick<
    NoShowCardHoldCreateInput,
    "authExpiresAtIso" | "captureSuccessRatePct" | "noShowRiskScore" | "autoCaptureEnabled"
  >,
  nowMs: number = Date.now()
): NoShowCardHoldPolicyDecision {
  const expiresAtMs = new Date(input.authExpiresAtIso).getTime();
  const authExpired = expiresAtMs <= nowMs;
  const kpiCompliant = input.captureSuccessRatePct >= KPI_MIN_CAPTURE_SUCCESS_RATE_PCT;
  const autoCaptureRecommended =
    input.autoCaptureEnabled && !authExpired && input.noShowRiskScore >= AUTO_CAPTURE_RISK_THRESHOLD;

  let holdAction: NoShowCardHoldAction;
  if (authExpired) {
    holdAction = "REAUTH_REQUIRED";
  } else if (input.autoCaptureEnabled && input.noShowRiskScore >= IMMEDIATE_CAPTURE_RISK_THRESHOLD) {
    holdAction = "AUTO_CAPTURE_FEE";
  } else if (input.autoCaptureEnabled && input.noShowRiskScore >= AUTO_CAPTURE_RISK_THRESHOLD) {
    holdAction = "HOLD_WITH_AUTO_CAPTURE_ARMED";
  } else {
    holdAction = "HOLD_ONLY";
  }

  return {
    authExpired,
    reAuthReminderRequired: authExpired,
    reAuthChannel: authExpired ? "r25_email_reminder" : null,
    kpiCompliant,
    autoCaptureRecommended,
    holdAction,
    pciScope: "SAQ_A_TOKENIZED",
  };
}

function createNoShowCardHoldPrismaRouteHandlers(deps: NoShowCardHoldPrismaDeps) {
  class DecisionRepository extends PrismaAlcalenStateRepository {
    override async updateWithOptimisticLock(
      params: Parameters<PrismaAlcalenStateRepository["updateWithOptimisticLock"]>[0]
    ) {
      const row = await this.findActiveById(params.tenantId, params.id);
      if (!row) return { updated: false, reason: "NOT_FOUND" } as const;
      if (row.version !== params.expectedVersion || row.status === "CANCELLED")
        return { updated: false, reason: "VERSION_CONFLICT" } as const;
      if (params.status === "CANCELLED")
        return super.updateWithOptimisticLock({
          ...params,
          payload: {
            autoCaptureEnabled: false,
            policyRecommendation: null,
            holdAction: "CANCELLED",
            reAuthReminderRequired: false,
            reAuthChannel: null,
            captureAttestation: null,
            paymentMethodTokenFingerprint: null,
            holdDigest: null,
          },
        });
      return super.updateWithOptimisticLock(params);
    }
  }
  const repository = new DecisionRepository(
    "R18-F48",
    deps.prisma.alcalenNoShowCardHoldF48,
    deps.prisma.alcalenUsageLedger
  );

  return createAlcalenFeatureRouteHandlers<NoShowCardHoldCreateInput, NoShowCardHoldUpdateInput>({
    featureId: "R18-F48",
    eventType: "com.meridian.r18.no_show_card_hold_auto_fee_engine.v1",
    routePath: "/api/v2/alcalen/no-show-card-hold-auto-fee-engine",
    repository,
    resolveAuth: deps.resolveAuth,
    signingSecret: deps.signingSecret,
    createSchema: noShowCardHoldCreateSchema,
    updateSchema: noShowCardHoldUpdateSchema,
    circuitBreaker: deps.circuitBreaker,
    rateLimiter: deps.rateLimiter,
    extractDag: (input) =>
      input.holdNodes && input.holdEdges ? { nodes: input.holdNodes, edges: input.holdEdges } : null,
    computeDomainPayload: (input, actor, degraded) => {
      const policy = evaluateNoShowCardHoldPolicy(input);
      const tokenFingerprint = createHmac("sha256", deps.signingSecret)
        .update(JSON.stringify([actor.tenantId, input.paymentMethodToken]))
        .digest("hex")
        .slice(0, 16);
      const holdCanonical = [
        actor.tenantId,
        input.setupIntentId,
        tokenFingerprint,
        String(input.holdAmountCents),
        input.currency,
        input.authExpiresAtIso,
        input.noShowRiskScore.toFixed(4),
        input.r20LedgerRef ?? "none",
      ].join(":");
      const holdDigest = createHash("sha256").update(holdCanonical).digest("hex");
      const captureAttestation = createHmac("sha256", deps.signingSecret)
        .update(`${holdDigest}:${policy.holdAction}:${policy.kpiCompliant ? "kpi_ok" : "kpi_breach"}`)
        .digest("hex");

      return {
        contractVersion: "internal.billing.v1",
        setupIntentId: input.setupIntentId,
        paymentMethodTokenFingerprint: tokenFingerprint,
        holdAmountCents: input.holdAmountCents,
        currency: input.currency,
        noShowRiskScore: input.noShowRiskScore,
        captureSuccessRatePct: input.captureSuccessRatePct,
        authExpiresAtIso: input.authExpiresAtIso,
        autoCaptureEnabled: input.autoCaptureEnabled,
        bookingId: input.bookingId ?? null,
        r20LedgerRef: input.r20LedgerRef ?? null,
        authExpired: policy.authExpired,
        reAuthReminderRequired: policy.reAuthReminderRequired,
        reAuthChannel: policy.reAuthChannel,
        kpiCompliant: policy.kpiCompliant,
        autoCaptureRecommended: false,
        policyRecommendation: policy.holdAction,
        holdAction: policy.authExpired ? "REAUTH_REQUIRED" : "AWAITING_AUTHORIZATION",
        authorizationVerified: false,
        pciScope: policy.pciScope,
        holdDigest,
        captureAttestation,
        degradedFallback: degraded,
      };
    },
  });
}

export {
  createNoShowCardHoldPrismaRouteHandlers,
  evaluateNoShowCardHoldPolicy,
  noShowCardHoldCreateSchema,
  noShowCardHoldUpdateSchema,
};
export type {
  NoShowCardHoldAction,
  NoShowCardHoldCreateInput,
  NoShowCardHoldPolicyDecision,
  NoShowCardHoldPrismaDeps,
  NoShowCardHoldUpdateInput,
};
