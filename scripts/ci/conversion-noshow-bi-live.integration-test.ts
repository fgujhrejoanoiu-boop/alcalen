import { randomUUID } from "node:crypto";
import { prisma } from "@calcom/prisma";
import { expect, it, vi } from "vitest";
import { computeAuditChecksum } from "../../apps/api/v2/src/modules/alcalen/alcalen-resilience";
import { POST } from "../../apps/web/app/api/v2/alcalen/conversion-noshow-bi/outcomes/route";
import { scope } from "./team-query";

it("counts only consented outcomes and recomputes corrections without storing personal records", async () => {
  const { send, booking, other, verify, tenantId } = await scope("conversion-noshow-bi/outcomes", POST);
  const [a, b, foreign] = await Promise.all([booking(), booking(), booking(other.id)]);
  const input = { days: 7 };
  const read = async () => (await (await send(input)).json()).data;
  const grant = async (bookingUid: string, consentVersion = "analytics-v1") => {
    const idempotencyKey = randomUUID();
    const payloadJson = JSON.stringify({ bookingUid, gdprConsentGranted: true, consentVersion });
    const data = { tenantId, idempotencyKey, status: "QUALIFIED", version: 1, payloadJson };
    return prisma.alcalenCoreF02State.create({
      data: { ...data, auditChecksum: computeAuditChecksum({ featureId: "R18-F02", ...data }) },
    });
  };
  vi.stubEnv("ALCALEN_ANALYTICS_CONSENT_VERSIONS", "{}");
  expect(await read()).toEqual({ enabled: false });
  vi.stubEnv("ALCALEN_ANALYTICS_CONSENT_VERSIONS", JSON.stringify({ [tenantId]: ["analytics-v1"] }));
  await grant(foreign.uid);
  await grant(b.uid, "marketing-only");
  expect(await read()).toMatchObject({ confirmed: 0, noShows: 0, noShowRatePct: null });
  await grant(a.uid);
  await grant(a.uid);
  const otherConsent = await grant(b.uid);
  const attendee = await prisma.attendee.create({
    data: {
      name: "Reserved",
      email: "guest@example.invalid",
      timeZone: "UTC",
      bookingId: a.id,
      noShow: true,
    },
  });
  await prisma.booking.update({ where: { id: a.id }, data: { noShowHost: true } });
  expect(await read()).toEqual({ enabled: true, days: 7, confirmed: 2, noShows: 1, noShowRatePct: 50 });
  await prisma.booking.update({ where: { id: a.id }, data: { noShowHost: false } });
  await prisma.attendee.update({ where: { id: attendee.id }, data: { noShow: false } });
  expect(await read()).toMatchObject({ confirmed: 2, noShows: 0 });
  await prisma.alcalenCoreF02State.update({
    where: { id: otherConsent.id },
    data: { status: "DISQUALIFIED", payloadJson: "{}" },
  });
  expect(await read()).toMatchObject({ confirmed: 1, noShows: 0 });
  await prisma.booking.update({ where: { id: a.id }, data: { status: "CANCELLED" } });
  expect(await read()).toMatchObject({ confirmed: 0, noShowRatePct: null });
  await verify(input);
});
