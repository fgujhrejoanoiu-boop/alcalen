import { expect, it } from "vitest";
import { postMeetingOutcomeCreateSchema as create } from "./post_meeting_outcome_capture_prisma_repository";

const valid = {
  bookingId: "bkg-77001",
  r10RecapId: "r10-recap-01",
  r26DealId: "r26-deal-42",
  r04TranscriptAvailable: true,
  recordingConsentVerified: true,
  autoDispositionTag: "QUALIFIED",
  autoLoggedRatePct: 92,
  crmWebhookUrl: "https://crm.example.com/webhooks/outcomes",
};
it("accepts a well-formed request before checking boundary cases", () => {
  expect(create.safeParse(valid).success).toBe(true);
});
it.each([
  { crmWebhookUrl: "https://crm.example.com/hook?token=personal" },
  { crmWebhookUrl: "https://user@crm.example.com/hook" },
])("refuses invalid fields %j", (patch) => {
  expect(create.safeParse({ ...valid, ...patch }).success).toBe(false);
});
