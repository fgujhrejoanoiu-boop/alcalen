import { createHmac, timingSafeEqual } from "node:crypto";
import { performance } from "node:perf_hooks";
import type {
  HoldPolicyTier,
  NoShowAssessment,
  PaymentGatedRequest,
  RiskFactorSpan,
  RiskTier,
} from "./payment_gated_consultations_no_show_schema";

interface CalibratedPoolScoreResult {
  readonly calibratedRiskScore: number;
  readonly modelConfidence: number;
  readonly modelVersion: string;
}

interface ScoringPoolClient {
  scoreConsultation(tenantId: string, request: PaymentGatedRequest): Promise<CalibratedPoolScoreResult>;
}

const DEFAULT_DEPOSIT_PERCENT = 30;
const DEFAULT_WAIVE_BELOW_RISK = 20;
const DEFAULT_FULL_FEE_ABOVE_RISK = 75;
const PLATFORM_FEE_BPS = 250;
const HMAC_PREFIX = "sha256=";

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function roundTwo(value: number): number {
  return Math.round(value * 100) / 100;
}

function resolveRiskTier(riskScore: number): RiskTier {
  if (riskScore >= 75) {
    return "CRITICAL";
  }
  if (riskScore >= 50) {
    return "HIGH";
  }
  if (riskScore >= 25) {
    return "MODERATE";
  }
  return "LOW";
}

function computeHeuristicSignals(request: PaymentGatedRequest): {
  readonly score: number;
  readonly spans: readonly RiskFactorSpan[];
} {
  const { attendeeHistory, consultation } = request;
  const spans: RiskFactorSpan[] = [];
  let rawScore = 18;

  if (attendeeHistory.priorBookingsCount > 0) {
    const noShowRatio = attendeeHistory.priorNoShowsCount / attendeeHistory.priorBookingsCount;
    const noShowContribution = roundTwo(noShowRatio * 48);
    rawScore += noShowContribution;
    spans.push({
      factor: "prior_no_show_rate",
      weight: 0.48,
      contribution: noShowContribution,
      sourceSpan: `attendeeHistory.priorNoShowsCount=${attendeeHistory.priorNoShowsCount}/${attendeeHistory.priorBookingsCount}`,
      rationale:
        attendeeHistory.priorNoShowsCount > 0
          ? `Historical no-show rate of ${Math.round(noShowRatio * 100)}% elevates attendance risk.`
          : "Clean prior attendance record reduces no-show risk.",
    });

    if (attendeeHistory.priorNoShowsCount === 0 && attendeeHistory.priorBookingsCount >= 3) {
      const loyaltyCredit = -10;
      rawScore += loyaltyCredit;
      spans.push({
        factor: "repeat_reliable_attendee",
        weight: 0.1,
        contribution: loyaltyCredit,
        sourceSpan: `attendeeHistory.priorBookingsCount=${attendeeHistory.priorBookingsCount}`,
        rationale: "Established reliable attendee with 3+ completed consultations.",
      });
    }
  } else {
    const newAttendeeContribution = 12;
    rawScore += newAttendeeContribution;
    spans.push({
      factor: "first_time_attendee",
      weight: 0.12,
      contribution: newAttendeeContribution,
      sourceSpan: "attendeeHistory.priorBookingsCount=0",
      rationale: "First-time attendee without prior attendance telemetry.",
    });
  }

  if (attendeeHistory.priorLateCancellationsCount > 0) {
    const lateCancelContribution = Math.min(18, attendeeHistory.priorLateCancellationsCount * 6);
    rawScore += lateCancelContribution;
    spans.push({
      factor: "late_cancellation_history",
      weight: 0.18,
      contribution: lateCancelContribution,
      sourceSpan: `attendeeHistory.priorLateCancellationsCount=${attendeeHistory.priorLateCancellationsCount}`,
      rationale: "Prior late cancellations correlate with elevated last-minute drop-off.",
    });
  }

  if (!attendeeHistory.verifiedPaymentMethod) {
    const unverifiedContribution = 15;
    rawScore += unverifiedContribution;
    spans.push({
      factor: "unverified_payment_method",
      weight: 0.15,
      contribution: unverifiedContribution,
      sourceSpan: "attendeeHistory.verifiedPaymentMethod=false",
      rationale: "No verified payment instrument on file increases abandonment risk.",
    });
  } else {
    const verifiedCredit = -6;
    rawScore += verifiedCredit;
    spans.push({
      factor: "verified_payment_method",
      weight: 0.06,
      contribution: verifiedCredit,
      sourceSpan: "attendeeHistory.verifiedPaymentMethod=true",
      rationale: "Verified payment instrument on file lowers no-show likelihood.",
    });
  }

  if (attendeeHistory.domainTrustTier === "DISPOSABLE") {
    rawScore += 18;
    spans.push({
      factor: "disposable_domain",
      weight: 0.18,
      contribution: 18,
      sourceSpan: "attendeeHistory.domainTrustTier=DISPOSABLE",
      rationale: "Disposable email domain strongly correlates with unfulfilled bookings.",
    });
  } else if (attendeeHistory.domainTrustTier === "TRUSTED") {
    rawScore -= 5;
    spans.push({
      factor: "trusted_domain",
      weight: 0.05,
      contribution: -5,
      sourceSpan: "attendeeHistory.domainTrustTier=TRUSTED",
      rationale: "Verified organizational domain lowers friction and no-show probability.",
    });
  }

  if (consultation.leadTimeHours > 168) {
    const longLeadContribution = 9;
    rawScore += longLeadContribution;
    spans.push({
      factor: "extended_lead_time",
      weight: 0.09,
      contribution: longLeadContribution,
      sourceSpan: `consultation.leadTimeHours=${consultation.leadTimeHours}`,
      rationale: "Bookings scheduled more than 7 days out exhibit higher schedule drift.",
    });
  }

  if (consultation.timezoneMismatchHours >= 6) {
    const tzContribution = 7;
    rawScore += tzContribution;
    spans.push({
      factor: "timezone_mismatch",
      weight: 0.07,
      contribution: tzContribution,
      sourceSpan: `consultation.timezoneMismatchHours=${consultation.timezoneMismatchHours}`,
      rationale: "Large cross-timezone offset increases calendar misinterpretation risk.",
    });
  }

  return {
    score: roundTwo(clamp(rawScore, 0, 100)),
    spans,
  };
}

function computeHoldRequirement(
  riskScore: number,
  request: PaymentGatedRequest
): {
  readonly holdPolicyTier: HoldPolicyTier;
  readonly holdAmountCents: number;
  readonly platformFeeCents: number;
} {
  const feeCents = request.consultation.consultationFeeCents;
  const overrides = request.policyOverrides;
  const waiveBelow = overrides?.waiveBelowRiskScore ?? DEFAULT_WAIVE_BELOW_RISK;
  const fullFeeAbove = overrides?.fullFeeAboveRiskScore ?? DEFAULT_FULL_FEE_ABOVE_RISK;
  const depositPercent = overrides?.depositPercent ?? DEFAULT_DEPOSIT_PERCENT;

  if (feeCents === 0 || overrides?.vipWaiver === true || riskScore < waiveBelow) {
    return {
      holdPolicyTier: "WAIVED",
      holdAmountCents: 0,
      platformFeeCents: 0,
    };
  }

  if (riskScore >= fullFeeAbove) {
    const platformFeeCents = Math.round((feeCents * PLATFORM_FEE_BPS) / 10_000);
    return {
      holdPolicyTier: "FULL_FEE",
      holdAmountCents: feeCents,
      platformFeeCents,
    };
  }

  const holdAmountCents = Math.max(1, Math.round((feeCents * depositPercent) / 100));
  const platformFeeCents = Math.round((holdAmountCents * PLATFORM_FEE_BPS) / 10_000);
  return {
    holdPolicyTier: "DEPOSIT",
    holdAmountCents,
    platformFeeCents,
  };
}

function computeWebhookSignature(rawBody: string, secret: string): string {
  const digest = createHmac("sha256", secret).update(rawBody, "utf8").digest("hex");
  return `${HMAC_PREFIX}${digest}`;
}

function verifyWebhookSignature(rawBody: string, signatureHeader: string, secret: string): boolean {
  if (!secret || !signatureHeader) {
    return false;
  }

  const normalizedHeader = signatureHeader.startsWith(HMAC_PREFIX)
    ? signatureHeader.slice(HMAC_PREFIX.length)
    : signatureHeader;

  if (!/^[0-9a-f]{64}$/i.test(normalizedHeader)) {
    return false;
  }

  const expectedHex = createHmac("sha256", secret).update(rawBody, "utf8").digest("hex");
  const expectedBuf = Buffer.from(expectedHex, "hex");
  const providedBuf = Buffer.from(normalizedHeader.toLowerCase(), "hex");

  if (expectedBuf.length !== providedBuf.length) {
    return false;
  }

  return timingSafeEqual(expectedBuf, providedBuf);
}

class PaymentGatedAdapter {
  private readonly degradedTenants = new Set<string>();
  private readonly scoringPool: ScoringPoolClient | null;

  constructor(scoringPool?: ScoringPoolClient) {
    this.scoringPool = scoringPool ?? null;
  }

  markTenantDegraded(tenantId: string): void {
    this.degradedTenants.add(tenantId);
  }

  clearTenantDegraded(tenantId: string): void {
    this.degradedTenants.delete(tenantId);
  }

  isTenantDegraded(tenantId: string): boolean {
    return this.degradedTenants.has(tenantId);
  }

  async evaluateNoShowAndHold(tenantId: string, request: PaymentGatedRequest): Promise<NoShowAssessment> {
    const startedAt = performance.now();
    const heuristic = computeHeuristicSignals(request);

    if (!this.degradedTenants.has(tenantId) && this.scoringPool) {
      try {
        const poolResult = await this.scoringPool.scoreConsultation(tenantId, request);
        const blendedScore = roundTwo(
          clamp(poolResult.calibratedRiskScore * 0.65 + heuristic.score * 0.35, 0, 100)
        );
        const hold = computeHoldRequirement(blendedScore, request);
        const latencyMs = roundTwo(performance.now() - startedAt);

        const spans: RiskFactorSpan[] = [
          ...heuristic.spans,
          {
            factor: "calibrated_pool_model",
            weight: 0.65,
            contribution: roundTwo(poolResult.calibratedRiskScore * 0.65),
            sourceSpan: `scoringPool.modelVersion=${poolResult.modelVersion}`,
            rationale: `Calibrated scoring pool returned ${roundTwo(poolResult.calibratedRiskScore)} risk score.`,
          },
        ];

        return {
          riskScore: blendedScore,
          confidenceScore: roundTwo(clamp(poolResult.modelConfidence, 0.5, 0.99)),
          riskTier: resolveRiskTier(blendedScore),
          holdPolicyTier: hold.holdPolicyTier,
          holdAmountCents: hold.holdAmountCents,
          platformFeeCents: hold.platformFeeCents,
          currency: request.consultation.currency,
          scoringMode: "CALIBRATED_POOL",
          degradedFallback: false,
          latencyMs,
          rationaleSpans: spans,
        };
      } catch {
        this.degradedTenants.add(tenantId);
      }
    }

    const hold = computeHoldRequirement(heuristic.score, request);
    const latencyMs = roundTwo(performance.now() - startedAt);
    const dataRichnessBoost = Math.min(0.18, request.attendeeHistory.priorBookingsCount * 0.03);
    const fallbackConfidence = roundTwo(clamp(0.72 + dataRichnessBoost, 0.72, 0.9));

    return {
      riskScore: heuristic.score,
      confidenceScore: fallbackConfidence,
      riskTier: resolveRiskTier(heuristic.score),
      holdPolicyTier: hold.holdPolicyTier,
      holdAmountCents: hold.holdAmountCents,
      platformFeeCents: hold.platformFeeCents,
      currency: request.consultation.currency,
      scoringMode: "DETERMINISTIC_FALLBACK",
      degradedFallback: this.degradedTenants.has(tenantId),
      latencyMs,
      rationaleSpans: [...heuristic.spans],
    };
  }

  computeWebhookSignature(rawBody: string, secret: string): string {
    return computeWebhookSignature(rawBody, secret);
  }

  verifyWebhookSignature(rawBody: string, signatureHeader: string, secret: string): boolean {
    return verifyWebhookSignature(rawBody, signatureHeader, secret);
  }
}

export { PaymentGatedAdapter, computeWebhookSignature, verifyWebhookSignature };
export type { CalibratedPoolScoreResult, ScoringPoolClient };
