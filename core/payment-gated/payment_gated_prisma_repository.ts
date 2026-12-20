import { createHmac } from "node:crypto";
import { z } from "zod";
import type { AlcalenRole, GuardDecision } from "../../apps/api/v2/src/modules/alcalen/alcalen-auth";
import type { AlcalenBatch1PrismaClient } from "../../apps/api/v2/src/modules/alcalen/alcalen-prisma-types";
import {
  type TenantCircuitBreaker,
  type TenantTokenBucketLimiter,
  verifyHmacSignature,
} from "../../apps/api/v2/src/modules/alcalen/alcalen-resilience";
import {
  createAlcalenFeatureRouteHandlers,
  PrismaAlcalenStateRepository,
} from "../../apps/api/v2/src/modules/alcalen/alcalen-route-handler";

const paymentGatedCreateSchema = z.object({
  bookingUid: z.string().min(3),
  amountCents: z.number().int().min(100),
  currency: z.enum(["USD", "EUR", "GBP", "INR"]),
  noShowFeePercent: z.number().int().min(0).max(100),
  stripePaymentIntentId: z.string().min(5),
  idempotencyKey: z.string().min(4).optional(),
});

const paymentGatedUpdateSchema = z.object({
  id: z.string().min(1),
  expectedVersion: z.number().int().min(1),
  status: z.enum(["ACTIVE", "CAPTURED", "NO_SHOW_CHARGED", "RELEASED", "DEGRADED_FALLBACK"]).optional(),
});

type PaymentGatedCreateInput = z.infer<typeof paymentGatedCreateSchema>;
type PaymentGatedUpdateInput = z.infer<typeof paymentGatedUpdateSchema>;

interface PaymentGatedPrismaDeps {
  prisma: Pick<AlcalenBatch1PrismaClient, "alcalenCoreF04State" | "alcalenUsageLedger">;
  resolveAuth: (req: {
    headers: Record<string, string | string[] | undefined>;
    requestedTenantId?: string;
    requiredRoles?: readonly AlcalenRole[];
  }) => Promise<GuardDecision>;
  signingSecret: string;
  circuitBreaker?: TenantCircuitBreaker;
  rateLimiter?: TenantTokenBucketLimiter;
}

/**
 * Verifies a Stripe webhook HMAC-SHA256 signature using constant-time comparison.
 */
function verifyStripeWebhookSignature(payload: string, signatureHex: string, webhookSecret: string): boolean {
  if (!payload || !signatureHex || !webhookSecret) {
    return false;
  }
  return verifyHmacSignature(payload, signatureHex, webhookSecret);
}

function createPaymentGatedPrismaRouteHandlers(deps: PaymentGatedPrismaDeps) {
  const repository = new PrismaAlcalenStateRepository(
    "R18-F04",
    deps.prisma.alcalenCoreF04State,
    deps.prisma.alcalenUsageLedger
  );

  return createAlcalenFeatureRouteHandlers<PaymentGatedCreateInput, PaymentGatedUpdateInput>({
    featureId: "R18-F04",
    eventType: "com.meridian.r18.payment_gated_consultations_no_show.v1",
    routePath: "/api/v2/alcalen/payment-gated-consultations-no-show",
    repository,
    resolveAuth: deps.resolveAuth,
    signingSecret: deps.signingSecret,
    createSchema: paymentGatedCreateSchema,
    updateSchema: paymentGatedUpdateSchema,
    circuitBreaker: deps.circuitBreaker,
    rateLimiter: deps.rateLimiter,
    computeDomainPayload: (input, actor, degraded) => {
      const noShowFeeCents = Math.round((input.amountCents * input.noShowFeePercent) / 100);
      const receiptHash = createHmac("sha256", deps.signingSecret)
        .update(
          JSON.stringify({
            featureId: "R18-F04",
            tenantId: actor.tenantId,
            actorId: actor.actorId,
            bookingUid: input.bookingUid,
            amountCents: input.amountCents,
            currency: input.currency,
            noShowFeePercent: input.noShowFeePercent,
            noShowFeeCents,
            stripePaymentIntentId: input.stripePaymentIntentId,
          }),
          "utf8"
        )
        .digest("hex");

      return {
        bookingUid: input.bookingUid,
        amountCents: input.amountCents,
        currency: input.currency,
        noShowFeePercent: input.noShowFeePercent,
        noShowFeeCents,
        stripePaymentIntentId: input.stripePaymentIntentId,
        receiptHash,
        recordedByActorId: actor.actorId,
        degradedFallback: degraded,
      };
    },
  });
}

export {
  createPaymentGatedPrismaRouteHandlers,
  paymentGatedCreateSchema,
  paymentGatedUpdateSchema,
  verifyStripeWebhookSignature,
};
export type { PaymentGatedCreateInput, PaymentGatedPrismaDeps, PaymentGatedUpdateInput };
