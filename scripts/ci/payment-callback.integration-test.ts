import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { prisma } from "@calcom/prisma";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { issueAlcalenBearerToken } from "../../apps/api/v2/src/modules/alcalen/alcalen-auth";
import { runtimeEnv } from "../../apps/api/v2/src/modules/alcalen/alcalen-env";
import * as quote from "../../apps/web/app/api/v2/alcalen/payment-gated/route";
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
  vi.stubEnv("ALCALEN_SIGNING_SECRET", secret);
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

async function setupQuote() {
  const team = await prisma.team.create({ data: { name: randomUUID() } });
  const foreign = await prisma.team.create({ data: { name: randomUUID() } });
  const admin = await prisma.user.create({ data: { email: randomUUID() + "@example.invalid" } });
  await prisma.membership.createMany({
    data: [team, foreign].map(({ id: teamId }) => ({
      teamId,
      userId: admin.id,
      role: "ADMIN" as const,
      accepted: true,
    })),
  });
  const eventType = await prisma.eventType.create({
    data: { slug: randomUUID(), length: 30, title: "Quote", teamId: team.id },
  });
  const booking = await prisma.booking.create({
    data: {
      uid: randomUUID(),
      eventTypeId: eventType.id,
      title: "Quote",
      startTime: new Date(),
      endTime: new Date(Date.now() + 1800000),
    },
  });
  await prisma.app.upsert({
    where: { slug: "stripe" },
    create: { slug: "stripe", dirName: "stripepayment", categories: ["payment"] },
    update: {},
  });
  const externalId = "pi_" + randomBytes(12).toString("hex");
  const record = await prisma.payment.create({
    data: {
      bookingId: booking.id,
      appId: "stripe",
      uid: randomUUID(),
      externalId,
      amount: 2200,
      fee: 0,
      currency: "usd",
      data: { stripeAccount: account, livemode: false },
      success: false,
      refunded: false,
    },
  });
  const key = randomUUID();
  const request = (teamId: number, amountCents = 2200) =>
    quote.POST(
      new Request("https://calendar.example.invalid/api/v2/alcalen/payment-gated", {
        method: "POST",
        headers: {
          authorization:
            "Bearer " +
            issueAlcalenBearerToken(
              { tenantId: "team-" + teamId, sub: "user-" + admin.id, roles: ["admin"] },
              secret
            ),
          "idempotency-key": key,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          bookingUid: booking.uid,
          amountCents,
          currency: "USD",
          noShowFeePercent: 50,
          stripePaymentIntentId: externalId,
        }),
      })
    );
  return { request, foreign, team, record, externalId, booking };
}
it("checks the team, amount and live grant before linking a quote, including replay", async () => {
  const { team, foreign, record, request } = await setupQuote();
  expect((await request(foreign.id)).status).toBe(403);
  expect((await request(team.id, 1100)).status).toBe(403);
  const linked = await request(team.id);
  expect(linked.status).toBe(201);
  expect(JSON.parse((await linked.json()).data.payloadJson).mode).toBe("linked");
  expect((await request(team.id)).status).toBe(200);
  await prisma.payment.update({ where: { id: record.id }, data: { refunded: true } });
  expect((await request(team.id)).status).toBe(403);
  expect(await prisma.alcalenUsageLedger.count({ where: { tenantId: "team-" + team.id } })).toBe(1);
  expect(await prisma.alcalenCreateReceipt.count({ where: { tenantId: "team-" + foreign.id } })).toBe(0);
});

it("requires a valid capture deadline and refuses canceled payment intents even on replay", async () => {
  const { team, request, externalId, booking } = await setupQuote();
  const authId = "evt_" + randomBytes(16).toString("hex");
  const updated = {
    ...event,
    id: authId,
    created: now - 10,
    type: "payment_intent.amount_capturable_updated",
    data: {
      object: {
        ...payment,
        id: externalId,
        status: "requires_capture",
        amount_received: 0,
        amount_capturable: 2200,
        latest_charge: "ch_reference",
      },
    },
  };
  expect((await submit(updated)).status).toBe(200);
  expect((await request(team.id)).status).toBe(403);
  const charge = (created: number, until: number) => ({
    ...event,
    id: authId + "charge" + created,
    created,
    type: "charge.updated",
    data: {
      object: {
        object: "charge",
        payment_intent: externalId,
        amount: 2200,
        currency: "usd",
        paid: true,
        captured: false,
        status: "succeeded",
        payment_method_details: { card: { capture_before: until } },
      },
    },
  });
  const active = charge(now - 9, now + 3600);
  expect((await submit(active)).status).toBe(200);
  expect((await submit(charge(now - 9, now + 7200))).status).toBe(409);
  expect((await request(team.id)).status).toBe(201);
  expect((await request(team.id)).status).toBe(200);
  expect((await submit(charge(now - 7, now - 1))).status).toBe(200);
  expect((await request(team.id)).status).toBe(403);
  expect(
    (
      await submit({
        ...updated,
        id: authId + "cancel",
        created: now - 2,
        type: "payment_intent.canceled",
        data: { object: { ...payment, id: externalId, status: "canceled", amount_received: 0 } },
      })
    ).status
  ).toBe(200);
  expect((await (await submit(charge(now, now + 5500))).json()).result).toBe("superseded");
  expect((await request(team.id)).status).toBe(403);
  expect((await prisma.booking.findUniqueOrThrow({ where: { id: booking.id } })).paid).toBe(false);
  expect(await prisma.alcalenUsageLedger.count({ where: { tenantId: "team-" + team.id } })).toBe(1);
});
it("applies an expanded card deadline and rejects a future-dated provider event", async () => {
  const { team, request, externalId } = await setupQuote();
  const expanded = {
    ...event,
    id: "evt_" + randomBytes(16).toString("hex"),
    type: "payment_intent.amount_capturable_updated",
    data: {
      object: {
        ...payment,
        id: externalId,
        status: "requires_capture",
        amount_received: 0,
        amount_capturable: 2200,
        latest_charge: { object: "charge", payment_method_details: { card: { capture_before: now + 300 } } },
      },
    },
  };
  expect((await submit({ ...expanded, created: now + 3600 })).status).toBe(400);
  expect((await submit(expanded)).status).toBe(200);
  expect((await request(team.id)).status).toBe(201);
});
