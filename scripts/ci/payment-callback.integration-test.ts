import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { prisma } from "@calcom/prisma";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { runtimeEnv } from "../../apps/api/v2/src/modules/alcalen/alcalen-env";
import { POST } from "../../apps/web/app/api/v2/alcalen/payment-gated/webhook/route";

const secret = "whsec_" + randomBytes(32).toString("hex");
const id = "pi_" + randomBytes(12).toString("hex");
const now = Math.floor(Date.now() / 1000);
const account = "acct_Account42";
const payment = {
  object: "payment_intent",
  id,
  amount: 2200,
  currency: "usd",
  status: "succeeded",
  amount_received: 2200,
};
const event = {
  id: "evt_" + randomBytes(16).toString("hex"),
  account,
  created: now,
  livemode: false,
  type: "payment_intent.succeeded",
  data: { object: payment },
};
function submit(value: unknown, t = now, suffix = "") {
  const raw = JSON.stringify(value);
  const signature = createHmac("sha256", secret)
    .update(t + "." + raw)
    .digest("hex");
  return POST(
    new Request("https://calendar.example.invalid/api/v2/alcalen/payment-gated/webhook", {
      method: "POST",
      body: raw + suffix,
      headers: { "stripe-signature": "t=" + t + ",v1=" + signature },
    })
  );
}
beforeAll(() => {
  if (!runtimeEnv.DATABASE_URL || runtimeEnv.DATABASE_URL !== runtimeEnv.ALCALEN_TEST_DATABASE_URL)
    throw Error("Use a disposable database");
  vi.stubEnv("ALCALEN_STRIPE_CONNECT_WEBHOOK_SECRET", secret);
});
afterAll(async () => {
  vi.unstubAllEnvs();
  await prisma.$disconnect();
});
it("rejects a modified byte, stale or future timestamp and fractional cents", async () => {
  for (const res of await Promise.all([
    submit(event, now, " "),
    submit(event, now - 301),
    submit(event, now + 601),
    submit({ ...event, data: { object: { ...payment, amount: 22.01 } } }),
  ]))
    expect(res.status).toBe(400);
});
it("binds the connected account, settles exactly once and preserves a refund after a late capture", async () => {
  const team = await prisma.team.create({ data: { name: randomUUID() } });
  const type = await prisma.eventType.create({
    data: { teamId: team.id, title: "Paid", length: 30, slug: randomUUID() },
  });
  const booking = await prisma.booking.create({
    data: {
      eventTypeId: type.id,
      title: "Paid",
      uid: randomUUID(),
      startTime: new Date(),
      endTime: new Date(Date.now() + 1800000),
    },
  });
  await prisma.app.upsert({
    where: { slug: "stripe" },
    create: { slug: "stripe", dirName: "stripepayment", categories: ["payment"] },
    update: {},
  });
  const stored = await prisma.payment.create({
    data: {
      appId: "stripe",
      uid: randomUUID(),
      externalId: id,
      bookingId: booking.id,
      amount: 2200,
      currency: "usd",
      data: { stripeAccount: account, livemode: false },
      success: false,
      refunded: false,
      fee: 0,
    },
  });
  const paid = async () => (await prisma.booking.findUniqueOrThrow({ where: { id: booking.id } })).paid;
  expect((await submit({ ...event, account: "acct_Other" })).status).toBe(409);
  expect(await paid()).toBe(false);
  const results = await Promise.all([submit(event), submit(event)]);
  expect(await Promise.all(results.map(async (r) => (await r.json()).result)).then((v) => v.sort())).toEqual([
    "accepted",
    "duplicate",
  ]);
  expect(await paid()).toBe(true);
  const charge = {
    object: "charge",
    payment_intent: id,
    amount: 2200,
    amount_refunded: 2200,
    currency: "usd",
  };
  const refund = { ...event, id: event.id + "r", type: "charge.refunded", data: { object: charge } };
  expect((await submit(refund)).status).toBe(200);
  expect((await (await submit({ ...event, id: event.id + "old", created: now - 30 })).json()).result).toBe(
    "superseded"
  );
  expect(await paid()).toBe(false);
  expect((await prisma.payment.findUniqueOrThrow({ where: { id: stored.id } })).refunded).toBe(true);
  expect(
    await prisma.alcalenCreateReceipt.count({
      where: { tenantId: "team-" + team.id, featureKey: "stripe-booking" },
    })
  ).toBe(3);
});
