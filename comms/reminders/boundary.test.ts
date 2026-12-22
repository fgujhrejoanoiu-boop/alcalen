import { expect, it } from "vitest";
import { smsWhatsappReminderCreateSchema as create } from "./multi_channel_sms_whatsapp_reminders_prisma_repository";

const valid = {
  bookingId: "bk_sms_001",
  channel: "dual_failover",
  recipientPhoneE164: "+447700900123",
  templateLocale: "en-GB",
  offsetMinutesBefore: 120,
  optInConsentVerified: true,
  quietHoursRespect: true,
  deliveryLatencyMs: 280,
};
it("accepts a well-formed request before checking boundary cases", () => {
  expect(create.safeParse(valid).success).toBe(true);
});
it.each([
  { recipientPhoneE164: "447700900123" },
  { recipientPhoneE164: "+0123456789" },
  { recipientPhoneE164: "+4411111111111111111" },
])("refuses invalid fields %j", (patch) => {
  expect(create.safeParse({ ...valid, ...patch }).success).toBe(false);
});
