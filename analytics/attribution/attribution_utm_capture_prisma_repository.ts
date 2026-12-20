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

const attributionUtmCaptureCreateSchema = z.object({
  bookingUrl: z.string().url().max(2048),
  r29ClickId: z.string().min(1).max(256),
  utmSource: z.string().min(1).max(128),
  utmMedium: z.string().min(1).max(128),
  utmCampaign: z.string().min(1).max(256),
  utmTerm: z.string().max(256).optional(),
  utmContent: z.string().max(256).optional(),
  gdprConsentGranted: z.boolean().default(true),
  itpCookieStripped: z.boolean().default(false),
  r26DealId: z.string().min(1).max(128).default("r26-deal-pending"),
  r07RoasMetricKey: z.string().min(1).max(128).default("r07.attribution.roas_closed_loop"),
  idempotencyKey: z.string().min(4).optional(),
  attributionNodes: z.array(z.string()).optional(),
  attributionEdges: z.array(z.object({ from: z.string(), to: z.string() })).optional(),
});

const attributionUtmCaptureUpdateSchema = z.object({
  id: z.string().min(1),
  expectedVersion: z.number().int().min(1),
  status: z.enum(["ACTIVE", "GDPR_REDACTED", "FIRST_PARTY_QUERY_PASS", "ARCHIVED"]).optional(),
  gdprConsentGranted: z.boolean().optional(),
  itpCookieStripped: z.boolean().optional(),
  r26DealId: z.string().min(1).max(128).optional(),
  r07RoasMetricKey: z.string().min(1).max(128).optional(),
});

type AttributionUtmCaptureCreateInput = z.infer<typeof attributionUtmCaptureCreateSchema>;
type AttributionUtmCaptureUpdateInput = z.infer<typeof attributionUtmCaptureUpdateSchema>;

interface AttributionUtmCapturePrismaDeps {
  prisma: Pick<AlcalenBatch11PrismaClient, "alcalenAttributionUtmCaptureF52" | "alcalenUsageLedger">;
  resolveAuth: (req: {
    headers: Record<string, string | string[] | undefined>;
    requestedTenantId?: string;
    requiredRoles?: readonly AlcalenRole[];
  }) => Promise<GuardDecision>;
  signingSecret: string;
  circuitBreaker?: TenantCircuitBreaker;
  rateLimiter?: TenantTokenBucketLimiter;
}

interface AttributionEvaluationInput {
  bookingUrl: string;
  r29ClickId: string;
  utmSource: string;
  utmMedium: string;
  utmCampaign: string;
  utmTerm?: string;
  utmContent?: string;
  gdprConsentGranted: boolean;
  itpCookieStripped: boolean;
  r26DealId: string;
  r07RoasMetricKey: string;
}

interface AttributionEvaluationResult {
  bookingUrl: string;
  capturedClickId: string | null;
  piiStripped: boolean;
  gdprConsentGranted: boolean;
  itpCookieStripped: boolean;
  firstPartyQueryPassActive: boolean;
  utmRetentionPct: number;
  aggregateCampaignChannel: string;
  utmSource: string;
  utmMedium: string;
  utmCampaign: string;
  utmTerm: string | null;
  utmContent: string | null;
  r26DealId: string;
  r07RoasMetricKey: string;
  closedLoopRoasReady: boolean;
  recommendedState: "ACTIVE" | "GDPR_REDACTED" | "FIRST_PARTY_QUERY_PASS";
  attributionDigest: string;
  roasAttestationHmac: string;
}

function resolveRecommendedState(
  gdprConsentGranted: boolean,
  itpCookieStripped: boolean
): "ACTIVE" | "GDPR_REDACTED" | "FIRST_PARTY_QUERY_PASS" {
  if (!gdprConsentGranted) {
    return "GDPR_REDACTED";
  }
  if (itpCookieStripped) {
    return "FIRST_PARTY_QUERY_PASS";
  }
  return "ACTIVE";
}

function sanitizeBookingUrl(bookingUrl: string, gdprConsentGranted: boolean): string {
  if (gdprConsentGranted) {
    return bookingUrl;
  }
  try {
    const parsed = new URL(bookingUrl);
    for (const key of [
      "r29_click_id",
      "click_id",
      "gclid",
      "fbclid",
      "msclkid",
      "email",
      "utm_term",
      "utm_content",
    ]) {
      parsed.searchParams.delete(key);
    }
    return parsed.toString();
  } catch {
    return bookingUrl;
  }
}

function evaluateAttributionUtmCapture(
  input: AttributionEvaluationInput,
  signingSecret: string
): AttributionEvaluationResult {
  const capturedClickId = input.gdprConsentGranted ? input.r29ClickId : null;
  const piiStripped = !input.gdprConsentGranted;
  const firstPartyQueryPassActive = input.itpCookieStripped;
  const aggregateCampaignChannel = `${input.utmSource}/${input.utmMedium}`;
  const utmTerm = input.gdprConsentGranted ? (input.utmTerm ?? null) : null;
  const utmContent = input.gdprConsentGranted ? (input.utmContent ?? null) : null;
  const sanitizedUrl = sanitizeBookingUrl(input.bookingUrl, input.gdprConsentGranted);
  const recommendedState = resolveRecommendedState(input.gdprConsentGranted, input.itpCookieStripped);

  const digestCanonical = [
    capturedClickId ?? "REDACTED",
    input.utmSource,
    input.utmMedium,
    input.utmCampaign,
    utmTerm ?? "",
    utmContent ?? "",
    input.gdprConsentGranted ? "1" : "0",
    firstPartyQueryPassActive ? "1" : "0",
    input.r26DealId,
    input.r07RoasMetricKey,
  ].join("|");

  const attributionDigest = createHash("sha256").update(digestCanonical).digest("hex");
  const roasAttestationHmac = createHmac("sha256", signingSecret)
    .update(`${attributionDigest}|${input.r26DealId}|${input.r07RoasMetricKey}`)
    .digest("hex");

  return {
    bookingUrl: sanitizedUrl,
    capturedClickId,
    piiStripped,
    gdprConsentGranted: input.gdprConsentGranted,
    itpCookieStripped: input.itpCookieStripped,
    firstPartyQueryPassActive,
    utmRetentionPct: 100,
    aggregateCampaignChannel,
    utmSource: input.utmSource,
    utmMedium: input.utmMedium,
    utmCampaign: input.utmCampaign,
    utmTerm,
    utmContent,
    r26DealId: input.r26DealId,
    r07RoasMetricKey: input.r07RoasMetricKey,
    closedLoopRoasReady: true,
    recommendedState,
    attributionDigest,
    roasAttestationHmac,
  };
}

function createAttributionUtmCapturePrismaRouteHandlers(deps: AttributionUtmCapturePrismaDeps) {
  const repository = new PrismaAlcalenStateRepository(
    "R18-F52",
    deps.prisma.alcalenAttributionUtmCaptureF52,
    deps.prisma.alcalenUsageLedger
  );

  return createAlcalenFeatureRouteHandlers<
    AttributionUtmCaptureCreateInput,
    AttributionUtmCaptureUpdateInput
  >({
    featureId: "R18-F52",
    eventType: "com.meridian.r18.r29_attribution_hidden_utm_capture.v1",
    routePath: "/api/v2/alcalen/r29-attribution-hidden-utm-capture",
    repository,
    resolveAuth: deps.resolveAuth,
    signingSecret: deps.signingSecret,
    createSchema: attributionUtmCaptureCreateSchema,
    updateSchema: attributionUtmCaptureUpdateSchema,
    circuitBreaker: deps.circuitBreaker,
    rateLimiter: deps.rateLimiter,
    extractDag: (input) =>
      input.attributionNodes && input.attributionEdges
        ? { nodes: input.attributionNodes, edges: input.attributionEdges }
        : null,
    computeDomainPayload: (input) => {
      const evaluation = evaluateAttributionUtmCapture(input, deps.signingSecret);
      return {
        ...evaluation,
      };
    },
  });
}

export {
  attributionUtmCaptureCreateSchema,
  attributionUtmCaptureUpdateSchema,
  createAttributionUtmCapturePrismaRouteHandlers,
  evaluateAttributionUtmCapture,
};
export type {
  AttributionEvaluationInput,
  AttributionEvaluationResult,
  AttributionUtmCaptureCreateInput,
  AttributionUtmCapturePrismaDeps,
  AttributionUtmCaptureUpdateInput,
};
