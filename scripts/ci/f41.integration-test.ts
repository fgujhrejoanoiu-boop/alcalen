import * as primary from "../../apps/web/app/api/v2/alcalen/instant-concierge/route";
import * as alias from "../../apps/web/app/api/v2/alcalen/instant-form-to-meet-concierge/route";
import { verifyFeatureRoutes } from "./feature-route-contract";

verifyFeatureRoutes(
  "R18-F41",
  ["instant-concierge", primary],
  ["instant-form-to-meet-concierge", alias],
  {
    leadEmailDomain: "AcmeCorp.IO",
    formId: "demo-request-v2",
    gdprConsentGranted: true,
    spamScore: 12,
    crmLookupSource: "r26_live",
    assignedOwnerId: "rep-na-007",
    routeToSlotMs: 138,
    ruleNodes: ["form-submit", "gdpr-check", "crm-lookup", "slot-render"],
    ruleEdges: [
      { from: "form-submit", to: "gdpr-check" },
      { from: "gdpr-check", to: "crm-lookup" },
      { from: "crm-lookup", to: "slot-render" },
    ],
  },
  {
    invalid: [
      [{ leadEmailDomain: "person@domain.example" }, 400],
      [{ assignedOwnerId: "  " }, 400],
    ],
  }
);
