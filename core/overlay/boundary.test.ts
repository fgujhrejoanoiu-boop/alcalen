import { expect, it } from "vitest";
import { dynamicCalendarOverlayCreateSchema as create } from "./dynamic_calendar_overlay_prisma_repository";

const valid = {
  provider: "google",
  hostCalendarId: "cal_host_primary",
  zeroStorageReadOnly: true,
  overlayLoadLatencyMs: 185,
  oauthFrictionDetected: true,
  hostCandidateSlots: [
    { startIso: "2026-12-21T14:00:00Z", endIso: "2026-12-21T14:30:00Z", rank: 1 },
    { startIso: "2026-12-21T15:00:00Z", endIso: "2026-12-21T15:30:00Z", rank: 2 },
  ],
  transientInviteeBusySlots: [
    {
      startIso: "2026-12-21T14:00:00Z",
      endIso: "2026-12-21T14:15:00Z",
      title: "CONFIDENTIAL_INVITEE_BOARD_SYNC",
    },
  ],
};
it("accepts a well-formed request before checking boundary cases", () => {
  expect(create.safeParse(valid).success).toBe(true);
});
it.each([
  { hostCandidateSlots: [{ startIso: "2027-05-01T00:00:00Z", endIso: "2027-05-01T00:00:00Z" }] },
  { transientInviteeBusySlots: [{ startIso: "2027-05-02T00:00:00Z", endIso: "2027-05-01T00:00:00Z" }] },
])("refuses invalid fields %j", (patch) => {
  expect(create.safeParse({ ...valid, ...patch }).success).toBe(false);
});
