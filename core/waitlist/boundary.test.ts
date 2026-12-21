import { expect, it } from "vitest";
import {
  eligibleForChannel,
  smartWaitlistBackfillCreateSchema as schema,
} from "./smart_waitlist_backfill_prisma_repository";

const entry = { contactId: "c", priorityScore: 1, smsOptInConsent: true };
it("requires explicit channel consent and honors the selected transport", () => {
  const input = schema.parse({ cancelledSlotId: "slot", waitlistEntries: [entry] });
  expect(eligibleForChannel(input.waitlistEntries, "email_only")[0]).toMatchObject({
    smsOptInConsent: false,
    emailOptInConsent: false,
  });
  expect(eligibleForChannel([{ ...entry, emailOptInConsent: true }], "sms_only")[0].emailOptInConsent).toBe(
    false
  );
});
it("rejects inconsistent permissions for duplicated contacts", () => {
  expect(
    schema.safeParse({
      cancelledSlotId: "slot",
      waitlistEntries: [entry, { ...entry, smsOptInConsent: false }],
    }).success
  ).toBe(false);
});
