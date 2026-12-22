import { createHash } from "node:crypto";
import type { PrismaTransaction } from "@calcom/prisma";
import type { Prisma } from "@calcom/prisma/client";
import Stripe from "stripe";
import { z } from "zod";

const eventEnvelope = z.object({
  id: z.string().regex(/^evt_[a-zA-Z0-9_]{1,160}$/),
  account: z.string().regex(/^acct_[a-zA-Z0-9]+$/),
  created: z.number().int().positive(),
  livemode: z.boolean(),
  type: z.string(),
  data: z.object({ object: z.unknown() }),
});
const amount = z.number().int().min(0).max(99999999);
const intentId = z
  .string()
  .regex(/^pi_[a-zA-Z0-9_]{4,120}$/)
  .refine((id) => !/\d{13,19}/.test(id));
const cardDetails = z.object({
  card: z.object({ capture_before: z.number().int().positive().safe().optional() }).nullish(),
});
const chargeDetails = z.object({
  object: z.literal("charge"),
  payment_method_details: cardDetails.nullish(),
});
const captureNotice = chargeDetails.extend({
  payment_intent: intentId,
  amount,
  currency: z.string().regex(/^[a-zA-Z]{3}$/),
  paid: z.boolean(),
  captured: z.boolean(),
  status: z.string(),
});
const intent = z.object({
  id: intentId,
  object: z.literal("payment_intent"),
  status: z.string(),
  amount,
  currency: z.string().length(3),
  amount_received: amount.optional(),
  amount_capturable: amount.optional(),
  latest_charge: z.union([z.string(), chargeDetails]).nullish(),
});
const refund = z.object({
  object: z.literal("charge"),
  payment_intent: intentId,
  amount,
  currency: z.string().length(3),
  amount_refunded: amount,
});
const webhook = (Stripe as typeof Stripe & { webhooks: Stripe.Webhooks }).webhooks;
function parseStripeEvent(raw: Buffer, signature: string, secret: string) {
  const times = signature.split(",").filter((part) => part.startsWith("t="));
  if (
    times.length !== 1 ||
    !/^t=\d+$/.test(times[0]) ||
    Math.abs(Date.now() / 1000 - Number(times[0].slice(2))) > 300
  )
    throw Error("Invalid Stripe timestamp");
  const event = eventEnvelope.parse(webhook.constructEvent(raw, signature, secret, 300));
  if (event.created > Math.floor(Date.now() / 1000) + 300) throw Error("Invalid provider clock");
  if (event.type === "charge.updated") {
    const notice = captureNotice.safeParse(event.data.object);
    if (!notice.success || notice.data.captured || !notice.data.paid || notice.data.status !== "succeeded")
      return null;
    const captureBefore = notice.data.payment_method_details?.card?.capture_before;
    if (!captureBefore) return null;
    return {
      ...event,
      externalId: notice.data.payment_intent,
      cents: notice.data.amount,
      currency: notice.data.currency.toUpperCase(),
      refunded: 0,
      phase: "requires_capture" as const,
      captureBefore,
    };
  }
  if (event.type === "charge.refunded") {
    const obj = refund.parse(event.data.object);
    if (obj.amount_refunded <= 0 || obj.amount_refunded > obj.amount) throw Error("Invalid refund");
    return {
      ...event,
      externalId: obj.payment_intent,
      cents: obj.amount,
      currency: obj.currency.toUpperCase(),
      refunded: obj.amount_refunded,
      phase: "refund" as const,
      captureBefore: undefined,
    };
  }
  const phases = new Map([
    ["payment_intent.succeeded", "succeeded"],
    ["payment_intent.canceled", "canceled"],
    ["payment_intent.amount_capturable_updated", "requires_capture"],
  ]);
  const phase = phases.get(event.type);
  if (!phase) return null;
  const obj = intent.parse(event.data.object);
  if (
    obj.status !== phase ||
    (phase === "succeeded" && obj.amount_received !== obj.amount) ||
    (phase === "requires_capture" && obj.amount_capturable !== obj.amount)
  )
    throw Error("Unsupported payment transition");
  return {
    ...event,
    externalId: obj.id,
    cents: obj.amount,
    currency: obj.currency.toUpperCase(),
    refunded: 0,
    phase,
    captureBefore:
      phase === "requires_capture" && typeof obj.latest_charge === "object"
        ? obj.latest_charge?.payment_method_details?.card?.capture_before
        : undefined,
  };
}
type Callback = NonNullable<ReturnType<typeof parseStripeEvent>>;
class PaymentMismatch extends Error {}
async function reconcile(tx: PrismaTransaction, event: Callback) {
  const [row] = await tx.$queryRaw<
    {
      id: number;
      bookingId: number;
      teamId: number;
      currency: string;
      amount: number;
      success: boolean;
      refunded: boolean;
      data: Prisma.JsonObject;
    }[]
  >`
 SELECT p.id,p."bookingId",e."teamId",p.currency,p.amount,p.success,p.refunded,p.data
 FROM "Payment" p JOIN "Booking" b ON b.id=p."bookingId" JOIN "EventType" e ON e.id=b."eventTypeId"
 WHERE p."externalId"=${event.externalId} AND p."appId"='stripe' AND e."teamId" IS NOT NULL
 FOR UPDATE OF b,p FOR SHARE OF e`;
  if (
    !row ||
    row.data.stripeAccount !== event.account ||
    row.data.livemode !== event.livemode ||
    row.amount !== event.cents ||
    row.currency.toUpperCase() !== event.currency
  )
    throw new PaymentMismatch();
  const key = { tenantId: "team-" + row.teamId, featureKey: "stripe-booking", idempotencyKey: event.id };
  const requestHash = createHash("sha256")
    .update(
      JSON.stringify([
        event.account,
        event.externalId,
        event.phase,
        event.created,
        event.currency,
        event.cents,
        event.refunded,
        ...(event.captureBefore === undefined ? [] : [event.captureBefore]),
      ])
    )
    .digest("hex");
  const { count } = await tx.alcalenCreateReceipt.createMany({
    data: [{ ...key, requestHash }],
    skipDuplicates: true,
  });
  if (!count) {
    const receipt = await tx.alcalenCreateReceipt.findUniqueOrThrow({
      where: { tenantId_featureKey_idempotencyKey: key },
    });
    if (receipt.requestHash !== requestHash) throw new PaymentMismatch();
    return "duplicate";
  }
  // A refund can arrive before the capture. Never regress a terminal state on redelivery.
  const prev = row.data.alcalenStripe;
  const cursor =
    prev === undefined
      ? null
      : z.object({ created: z.number().int(), phase: z.string(), refunded: z.number().int() }).parse(prev);
  if (row.refunded || (event.phase === "refund" && event.refunded <= (cursor?.refunded ?? 0)))
    return "superseded";
  if (
    event.phase !== "refund" &&
    (row.success || cursor?.phase === "canceled" || (cursor && cursor.created > event.created))
  )
    return "superseded";
  const success = event.phase === "succeeded" || event.phase === "refund";
  const refunded = event.phase === "refund" && event.refunded === row.amount;
  const marker = {
    created: event.created,
    phase: event.phase,
    refunded: event.refunded,
    ...(event.captureBefore === undefined ? {} : { captureBefore: event.captureBefore }),
  };
  await tx.payment.update({
    where: { id: row.id },
    data: { success, refunded, data: { ...row.data, alcalenStripe: marker } },
  });
  if (success) {
    const settled = await tx.payment.count({
      where: { bookingId: row.bookingId, success: true, refunded: false },
    });
    await tx.booking.update({ where: { id: row.bookingId }, data: { paid: settled > 0 } });
  }
  return "accepted";
}
export { intentId, parseStripeEvent, PaymentMismatch, reconcile };
