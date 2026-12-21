import * as alias from "../../apps/web/app/api/v2/alcalen/live-instant-call-queue/route";
import * as primary from "../../apps/web/app/api/v2/alcalen/live-instant-call-queue-talk-now/route";
import { verifyFeatureRoutes } from "./feature-route-contract";

verifyFeatureRoutes(
  "R18-F59",
  ["live-instant-call-queue-talk-now", primary],
  ["live-instant-call-queue", alias],
  {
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
  },
  {
    invalid: [
      [
        {
          onlineReps: [
            { repId: "r", presenceState: "ONLINE", activeCalls: 0 },
            { repId: "r", presenceState: "OFFLINE", activeCalls: 0 },
          ],
        },
        400,
      ],
      [{ callConsentBannerAccepted: "yes" }, 400],
    ],
  }
);
