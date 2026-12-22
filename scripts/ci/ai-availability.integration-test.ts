import { randomBytes, randomUUID } from "node:crypto";
import { prisma } from "@calcom/prisma";
import { afterAll, expect, it, vi } from "vitest";
import { issueAlcalenBearerToken } from "../../apps/api/v2/src/modules/alcalen/alcalen-auth";
import { runtimeEnv } from "../../apps/api/v2/src/modules/alcalen/alcalen-env";
import * as primary from "../../apps/web/app/api/v2/alcalen/ai-natural-language-rescheduler/route";
import * as alias from "../../apps/web/app/api/v2/alcalen/ai-rescheduler/route";

afterAll(async () => {
  vi.unstubAllEnvs();
  await prisma.$disconnect();
});
async function account() {
  if (!runtimeEnv.DATABASE_URL || runtimeEnv.DATABASE_URL !== runtimeEnv.ALCALEN_TEST_DATABASE_URL)
    throw Error("Disposable database required");
  const secret = randomBytes(32).toString("hex");
  vi.stubEnv("ALCALEN_SIGNING_SECRET", secret);
  const { id: userId } = await prisma.user.create({ data: { email: `${randomUUID()}@example.invalid` } });
  const { id: teamId } = await prisma.team.create({ data: { name: randomUUID() } });
  await prisma.membership.create({ data: { userId, teamId, accepted: true, role: "ADMIN" } });
  const event = await prisma.eventType.create({
    data: { teamId, slug: randomUUID(), title: "Review", length: 30 },
  });
  const eventTypeId = event.id;
  await prisma.host.create({ data: { userId, eventTypeId } });
  const tenantId = "team-" + teamId;
  const authorization =
    "Bearer " + issueAlcalenBearerToken({ tenantId, sub: "user-" + userId, roles: ["admin"] }, secret);
  const from = Date.now() + 604800000;
  const t = (offset: number) => new Date(from + offset * 60000);
  const booking = (start: number) =>
    prisma.booking.create({
      data: {
        eventTypeId,
        userId,
        title: "Private appointment",
        uid: randomUUID(),
        startTime: t(start),
        endTime: t(start + 30),
        status: "ACCEPTED",
      },
    });
  const original = await booking(0);
  const send = (key: string, offsets: number[], uid = original.uid, route = primary) =>
    route.POST(
      new Request("https://calendar.example.invalid/api/v2/alcalen/ai-rescheduler", {
        method: "POST",
        headers: { authorization, "content-type": "application/json", "idempotency-key": key },
        body: JSON.stringify({
          bookingUid: uid,
          naturalLanguagePrompt: "Please move my appointment",
          timezone: "UTC",
          candidateSlots: offsets.map((n, i) => ({
            slotIso: t(n).toISOString(),
            semanticRank: i + 1,
            lexicalRank: i + 1,
          })),
        }),
      })
    );
  return { userId, eventTypeId, tenantId, t, send, booking };
}
it("ranks only available team slots, respects adjacent times and refuses stale replay", async () => {
  const { t, userId, eventTypeId, send, booking, tenantId } = await account();
  const offsets = [0, 60, 120, 180, 240, 270];
  await booking(60);
  await prisma.outOfOfficeEntry.create({ data: { uuid: randomUUID(), userId, start: t(125), end: t(170) } });
  await prisma.selectedSlots.create({
    data: {
      userId,
      eventTypeId,
      uid: randomUUID(),
      slotUtcStartDate: t(192),
      slotUtcEndDate: t(210),
      releaseAt: t(190),
    },
  });
  const calendar = await prisma.selectedCalendar.create({
    data: { externalId: randomUUID(), userId, integration: "google_calendar" },
  });
  await prisma.calendarCacheEvent.create({
    data: {
      selectedCalendarId: calendar.id,
      externalId: randomUUID(),
      externalEtag: "etag",
      start: t(240),
      end: t(270),
    },
  });
  expect((await send(randomUUID(), offsets, randomUUID())).status).toBe(403);
  expect((await send(randomUUID(), [60, 180, 240])).status).toBe(409);
  const key = randomUUID();
  const created = await send(key, offsets);
  expect(created.status).toBe(201);
  const data = (await created.json()).data;
  expect(JSON.parse(data.payloadJson)).toMatchObject({
    candidateCount: 1,
    bestSlotIso: t(270).toISOString(),
    durationMs: 1800000,
    availabilityBasis: "TEAM_RECORDS",
  });
  expect((await send(key, offsets, undefined, alias)).status).toBe(200);
  await booking(270);
  expect((await send(key, offsets)).status).toBe(409);
  expect(await prisma.alcalenCreateReceipt.count({ where: { tenantId } })).toBe(1);
  expect(await prisma.alcalenUsageLedger.count({ where: { tenantId } })).toBe(1);
});
