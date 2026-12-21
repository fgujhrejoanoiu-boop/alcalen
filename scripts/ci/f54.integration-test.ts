import * as primary from "../../apps/web/app/api/v2/alcalen/smart-waitlist-backfill/route";
import * as alias from "../../apps/web/app/api/v2/alcalen/smart-waitlist-cancellation-backfill/route";
import { verifyFeatureRoutes } from "./feature-route-contract";

verifyFeatureRoutes(
  "R18-F54",
  ["smart-waitlist-backfill", primary],
  ["smart-waitlist-cancellation-backfill", alias],
  {
    cancelledSlotId: "slot_2026_12_19_0900",
    claimLatencySec: 14,
    waitlistEntries: [
      { contactId: "cnt_alpha", priorityScore: 88, smsOptInConsent: true, emailOptInConsent: true },
      { contactId: "cnt_beta", priorityScore: 92, smsOptInConsent: false, emailOptInConsent: true },
      { contactId: "cnt_gamma", priorityScore: 76, smsOptInConsent: true, emailOptInConsent: false },
    ],
  }
);
