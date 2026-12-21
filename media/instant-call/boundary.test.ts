import { expect, it } from "vitest";
import { liveInstantCallQueueCreateSchema as create } from "./live_instant_call_queue_prisma_repository";

const valid = {
  leadId: "lead_acme_501",
  r38QualificationScore: 91,
  onlineReps: [
    { repId: "rep_01", presenceState: "ONLINE", activeCalls: 1 },
    { repId: "rep_02", presenceState: "ONLINE", activeCalls: 0 },
  ],
  callConsentBannerAccepted: true,
  connectLatencySec: 9.2,
  pickupRatePct: 78,
  r26LeadRef: "r26_lead_acme_501",
  r05PresenceChannel: "r05:presence:enterprise-ae",
};
it("accepts a well-formed request before checking boundary cases", () => {
  expect(create.safeParse(valid).success).toBe(true);
});
it.each([
  {
    onlineReps: [
      { repId: "r", presenceState: "ONLINE", activeCalls: 0 },
      { repId: "r", presenceState: "OFFLINE", activeCalls: 0 },
    ],
  },
  { callConsentBannerAccepted: "yes" },
])("refuses invalid fields %j", (patch) => {
  expect(create.safeParse({ ...valid, ...patch }).success).toBe(false);
});
