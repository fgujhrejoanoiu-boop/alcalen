import * as alias from "../../apps/web/app/api/v2/alcalen/dynamic-calendar-overlay/route";
import * as primary from "../../apps/web/app/api/v2/alcalen/dynamic-calendar-overlay-savvycal-ux/route";
import { verifyFeatureRoutes } from "./feature-route-contract";

verifyFeatureRoutes(
  "R18-F53",
  ["dynamic-calendar-overlay-savvycal-ux", primary],
  ["dynamic-calendar-overlay", alias],
  {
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
  },
  {
    invalid: [
      [{ hostCandidateSlots: [{ startIso: "2027-05-01T00:00:00Z", endIso: "2027-05-01T00:00:00Z" }] }, 400],
      [
        { transientInviteeBusySlots: [{ startIso: "2027-05-02T00:00:00Z", endIso: "2027-05-01T00:00:00Z" }] },
        400,
      ],
    ],
  }
);
