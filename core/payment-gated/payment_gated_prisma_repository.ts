import { createHmac } from "node:crypto";
import type { PrismaTransaction } from "@calcom/prisma";
import { z } from "zod";
import type { AlcalenRole, GuardDecision } from "../../apps/api/v2/src/modules/alcalen/alcalen-auth";
import type { AlcalenBatch1PrismaClient } from "../../apps/api/v2/src/modules/alcalen/alcalen-prisma-types";
import type {
  TenantCircuitBreaker,
  TenantTokenBucketLimiter,
} from "../../apps/api/v2/src/modules/alcalen/alcalen-resilience";
import {
  AlcalenDomainInvariantError,
  createAlcalenFeatureRouteHandlers,
  PrismaAlcalenStateRepository,
} from "../../apps/api/v2/src/modules/alcalen/alcalen-route-handler";
import { intentId } from "./stripe-events";

const paymentGatedCreateSchema = z.object({
  bookingUid: z.string().trim().min(3).max(128),
  amountCents: z.number().int().min(100).max(99999999),
  currency: z.enum(["USD", "EUR", "GBP", "INR"]),
  noShowFeePercent: z.number().int().min(0).max(100),
  stripePaymentIntentId: intentId,
  idempotencyKey: z.string().min(4).optional(),
});

const paymentGatedUpdateSchema = z.object({
  id: z.string().min(1),
  expectedVersion: z.number().int().min(1),
  status: z.enum(["ACTIVE", "DEGRADED_FALLBACK"]).optional(),
});

type PaymentGatedCreateInput = z.infer<typeof paymentGatedCreateSchema>;
type PaymentGatedUpdateInput = z.infer<typeof paymentGatedUpdateSchema>;

interface PaymentGatedPrismaDeps {
  paymentDb: Pick<PrismaTransaction, "$queryRaw">;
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

// A preliminary quote is not authorization to capture. Revalidate a recorded hold on every replay.
function canLinkPayment(raw: unknown) {
  if (raw === null) return true;
  const event = z
    .object({
      phase: z.enum(["requires_capture", "canceled", "succeeded", "refund"]),
      captureBefore: z.number().int().positive().safe().optional(),
    })
    .safeParse(raw);
  if (!event.success) return false;
  if (event.data.phase === "succeeded") return true;
  if (event.data.phase !== "requires_capture" || event.data.captureBefore === undefined) return false;
  return event.data.captureBefore > Math.floor(Date.now() / 1000);
}
function createPaymentGatedPrismaRouteHandlers(deps: PaymentGatedPrismaDeps) {
  class ConsultationRepository extends PrismaAlcalenStateRepository {
    override async createOrDeduplicate(
      params: Parameters<PrismaAlcalenStateRepository["createOrDeduplicate"]>[0]
    ) {
      if (!params.tenantId.startsWith("team-")) return super.createOrDeduplicate(params);
      if (!deps.paymentDb)
        throw new AlcalenDomainInvariantError(403, "PAYMENT_UNAVAILABLE", "Team payment unavailable");
      const payment = paymentGatedCreateSchema.parse(params.payload);
      const [linked] = await deps.paymentDb.$queryRaw<{ id: number; lastEvent: unknown }[]>`
 SELECT p.id,p.data->'alcalenStripe' AS "lastEvent" FROM "Payment" p JOIN "Booking" b ON b.id=p."bookingId" JOIN "EventType" e ON e.id=b."eventTypeId"
 WHERE p."externalId"=${payment.stripePaymentIntentId} AND p."appId"='stripe' AND b.uid=${payment.bookingUid}
 AND e."teamId"=${Number(params.tenantId.slice(5))} AND p.amount=${payment.amountCents}
 AND upper(p.currency)=${payment.currency} AND NOT p.refunded AND b.status::text NOT IN ('cancelled','rejected')
 FOR SHARE OF b,p,e`;
      if (!linked || !canLinkPayment(linked.lastEvent))
        throw new AlcalenDomainInvariantError(403, "PAYMENT_UNAVAILABLE", "Team payment unavailable");
      return super.createOrDeduplicate({ ...params, payload: { ...params.payload, mode: "linked" } });
    }
  }
  const repository = new ConsultationRepository(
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
        mode: "preview",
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

export { createPaymentGatedPrismaRouteHandlers, paymentGatedCreateSchema, paymentGatedUpdateSchema };
export type { PaymentGatedCreateInput, PaymentGatedPrismaDeps, PaymentGatedUpdateInput };
