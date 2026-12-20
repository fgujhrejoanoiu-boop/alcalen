import { z } from "zod";

const ISO_CURRENCY_REGEX = /^[A-Z]{3}$/;
const SHA256_HEX_REGEX = /^[0-9a-f]{64}$/;

const PaymentGatedStatusSchema = z.enum([
  "PENDING_ASSESSMENT",
  "HOLD_REQUIRED",
  "HOLD_AUTHORIZED",
  "WAIVED",
  "CAPTURED",
  "RELEASED",
  "NO_SHOW_FORFEITED",
  "CANCELLED",
  "DEGRADED_FALLBACK",
]);

const HoldPolicyTierSchema = z.enum(["WAIVED", "DEPOSIT", "FULL_FEE"]);

const RiskTierSchema = z.enum(["LOW", "MODERATE", "HIGH", "CRITICAL"]);

const ScoringModeSchema = z.enum(["CALIBRATED_POOL", "DETERMINISTIC_FALLBACK"]);

const LedgerEventTypeSchema = z.enum([
  "ASSESSMENT_RECORDED",
  "HOLD_CREATED",
  "HOLD_AUTHORIZED",
  "HOLD_CAPTURED",
  "HOLD_RELEASED",
  "NO_SHOW_PENALTY_APPLIED",
  "FEE_WAIVED",
  "USAGE_METRIC_RECORDED",
  "WEBHOOK_VERIFIED",
]);

const RiskFactorSpanSchema = z
  .object({
    factor: z.string().min(1).max(64),
    weight: z.number().min(0).max(1),
    contribution: z.number().min(-100).max(100),
    sourceSpan: z.string().min(1).max(200),
    rationale: z.string().min(1).max(300),
  })
  .strict();

const AttendeeHistorySchema = z
  .object({
    priorBookingsCount: z.number().int().min(0).max(10000),
    priorNoShowsCount: z.number().int().min(0).max(10000),
    priorLateCancellationsCount: z.number().int().min(0).max(10000),
    accountAgeDays: z.number().int().min(0).max(36500),
    verifiedPaymentMethod: z.boolean(),
    domainTrustTier: z.enum(["TRUSTED", "NEUTRAL", "DISPOSABLE"]),
  })
  .strict()
  .refine((data) => data.priorNoShowsCount <= data.priorBookingsCount, {
    message: "priorNoShowsCount cannot exceed priorBookingsCount",
    path: ["priorNoShowsCount"],
  });

const ConsultationContextSchema = z
  .object({
    bookingId: z.string().min(1).max(128),
    attendeeId: z.string().min(1).max(128),
    consultationType: z.string().min(1).max(128),
    scheduledStartIso: z.string().datetime({ offset: true }),
    leadTimeHours: z.number().min(0).max(8760),
    durationMinutes: z.number().int().min(5).max(480),
    consultationFeeCents: z.number().int().min(0).max(100_000_000),
    currency: z.string().regex(ISO_CURRENCY_REGEX, "Currency must be 3-letter uppercase ISO 4217"),
    timezoneMismatchHours: z.number().min(0).max(14),
    notes: z.string().max(2000).optional(),
  })
  .strict();

const PolicyOverridesSchema = z
  .object({
    depositPercent: z.number().min(10).max(90).optional(),
    waiveBelowRiskScore: z.number().min(0).max(100).optional(),
    fullFeeAboveRiskScore: z.number().min(0).max(100).optional(),
    vipWaiver: z.boolean().optional(),
  })
  .strict();

const PaymentGatedRequestSchema = z
  .object({
    schemaVersion: z.literal("1.0"),
    idempotencyKey: z.string().min(8).max(128),
    consultation: ConsultationContextSchema,
    attendeeHistory: AttendeeHistorySchema,
    policyOverrides: PolicyOverridesSchema.optional(),
  })
  .strict();

const NoShowAssessmentSchema = z
  .object({
    riskScore: z.number().min(0).max(100),
    confidenceScore: z.number().min(0).max(1),
    riskTier: RiskTierSchema,
    holdPolicyTier: HoldPolicyTierSchema,
    holdAmountCents: z.number().int().min(0),
    platformFeeCents: z.number().int().min(0),
    currency: z.string().regex(ISO_CURRENCY_REGEX),
    scoringMode: ScoringModeSchema,
    degradedFallback: z.boolean(),
    latencyMs: z.number().min(0),
    rationaleSpans: z.array(RiskFactorSpanSchema).min(1),
  })
  .strict();

const PaymentWebhookSchema = z
  .object({
    schemaVersion: z.literal("1.0"),
    eventId: z.string().min(8).max(128),
    stateId: z.string().uuid(),
    eventType: z.enum([
      "payment_hold.authorized",
      "payment_hold.captured",
      "payment_hold.released",
      "consultation.no_show",
      "consultation.cancelled",
    ]),
    amountCents: z.number().int().min(0),
    currency: z.string().regex(ISO_CURRENCY_REGEX),
    occurredAtIso: z.string().datetime({ offset: true }),
    providerReference: z.string().min(1).max(128),
  })
  .strict();

const PaymentGatedPatchSchema = z
  .object({
    expectedVersion: z.number().int().min(1),
    action: z.enum(["AUTHORIZE_HOLD", "CAPTURE_HOLD", "RELEASE_HOLD", "MARK_NO_SHOW", "CANCEL"]),
    reason: z.string().min(1).max(500).optional(),
    providerReference: z.string().min(1).max(128).optional(),
  })
  .strict();

const PaymentGatedPayloadSchema = z
  .object({
    schemaVersion: z.literal("1.0"),
    consultation: ConsultationContextSchema,
    attendeeHistory: AttendeeHistorySchema,
    assessment: NoShowAssessmentSchema,
    lastWebhookEventId: z.string().min(8).max(128).optional(),
    lastTransitionReason: z.string().max(500).optional(),
    providerReference: z.string().max(128).optional(),
  })
  .strict();

const PaymentLedgerEntrySchema = z
  .object({
    ledgerId: z.string().uuid(),
    stateId: z.string().uuid(),
    tenantId: z.string().min(1).max(128),
    eventType: LedgerEventTypeSchema,
    amountCents: z.number().int().min(0),
    platformFeeCents: z.number().int().min(0),
    currency: z.string().regex(ISO_CURRENCY_REGEX),
    externalReference: z.string().max(128).nullable(),
    metadataJson: z.record(z.unknown()),
    entryChecksum: z.string().regex(SHA256_HEX_REGEX),
    createdAt: z.string().datetime({ offset: true }),
  })
  .strict();

const PaymentGatedStateSchema = z
  .object({
    id: z.string().uuid(),
    tenantId: z.string().min(1).max(128),
    idempotencyKey: z.string().min(8).max(128),
    version: z.number().int().min(1),
    status: PaymentGatedStatusSchema,
    riskScore: z.number().min(0).max(100),
    holdAmountCents: z.number().int().min(0),
    currency: z.string().regex(ISO_CURRENCY_REGEX),
    payloadJson: PaymentGatedPayloadSchema,
    auditChecksum: z.string().regex(SHA256_HEX_REGEX),
    createdAt: z.string().datetime({ offset: true }),
    updatedAt: z.string().datetime({ offset: true }),
  })
  .strict();

type PaymentGatedStatus = z.infer<typeof PaymentGatedStatusSchema>;
type HoldPolicyTier = z.infer<typeof HoldPolicyTierSchema>;
type RiskTier = z.infer<typeof RiskTierSchema>;
type ScoringMode = z.infer<typeof ScoringModeSchema>;
type LedgerEventType = z.infer<typeof LedgerEventTypeSchema>;
type RiskFactorSpan = z.infer<typeof RiskFactorSpanSchema>;
type AttendeeHistory = z.infer<typeof AttendeeHistorySchema>;
type ConsultationContext = z.infer<typeof ConsultationContextSchema>;
type PolicyOverrides = z.infer<typeof PolicyOverridesSchema>;
type PaymentGatedRequest = z.infer<typeof PaymentGatedRequestSchema>;
type NoShowAssessment = z.infer<typeof NoShowAssessmentSchema>;
type PaymentWebhook = z.infer<typeof PaymentWebhookSchema>;
type PaymentGatedPatch = z.infer<typeof PaymentGatedPatchSchema>;
type PaymentGatedPayload = z.infer<typeof PaymentGatedPayloadSchema>;
type PaymentLedgerEntry = z.infer<typeof PaymentLedgerEntrySchema>;
type PaymentGatedState = z.infer<typeof PaymentGatedStateSchema>;

export {
  AttendeeHistorySchema,
  ConsultationContextSchema,
  HoldPolicyTierSchema,
  LedgerEventTypeSchema,
  NoShowAssessmentSchema,
  PaymentGatedPatchSchema,
  PaymentGatedPayloadSchema,
  PaymentGatedRequestSchema,
  PaymentGatedStateSchema,
  PaymentGatedStatusSchema,
  PaymentLedgerEntrySchema,
  PaymentWebhookSchema,
  PolicyOverridesSchema,
  RiskFactorSpanSchema,
  RiskTierSchema,
  ScoringModeSchema,
};

export type {
  AttendeeHistory,
  ConsultationContext,
  HoldPolicyTier,
  LedgerEventType,
  NoShowAssessment,
  PaymentGatedPatch,
  PaymentGatedPayload,
  PaymentGatedRequest,
  PaymentGatedState,
  PaymentGatedStatus,
  PaymentLedgerEntry,
  PaymentWebhook,
  PolicyOverrides,
  RiskFactorSpan,
  RiskTier,
  ScoringMode,
};
