import { expect, it } from "vitest";
import { spamBotBookingShieldCreateSchema as create } from "./spam_fake_email_bot_booking_shield_prisma_repository";

const valid = {
  bookingAttemptId: "att_live_001",
  inviteeEmail: "bot@throwaway.example",
  clientIpHash: "sha256ip_11223344",
  disposableDomainDetected: true,
  mxRecordValid: false,
  turnstileScore: 0.15,
  velocityPerMinute: 12,
  honeypotTriggered: false,
};
it("accepts a well-formed request before checking boundary cases", () => {
  expect(create.safeParse(valid).success).toBe(true);
});
it.each([
  { clientIpHash: "raw ip address" },
  { inviteeEmail: "missing-domain" },
  { turnstileScore: 1.01 },
])("refuses invalid fields %j", (patch) => {
  expect(create.safeParse({ ...valid, ...patch }).success).toBe(false);
});
