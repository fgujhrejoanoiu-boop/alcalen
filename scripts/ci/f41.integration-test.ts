import { expect } from "vitest";
import * as primary from "../../apps/web/app/api/v2/alcalen/instant-concierge/route";
import * as alias from "../../apps/web/app/api/v2/alcalen/instant-form-to-meet-concierge/route";
import { runDurabilityChecks } from "./feature-durability";

runDurabilityChecks(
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
  },
  {
    "withdrawal removes assignment and prevents an edit from restoring consent": async ({
      create,
      patch,
    }) => {
      const row = await create();
      await patch(row, { status: "BOOKED" }, 400);
      const next = await patch(row, { routeToSlotMs: 250 });
      expect(JSON.parse(next.payloadJson).slaCompliant).toBe(false);
      const stopped = await patch(next, { gdprConsentGranted: false });
      expect(JSON.parse(stopped.payloadJson)).toMatchObject({
        assignedOwnerId: null,
        leadEmailDomain: null,
        conciergeRoutingDigest: null,
        routingOutcome: "GDPR_BLOCKED",
      });
      await patch(stopped, { gdprConsentGranted: true }, 400);
      await patch(stopped, { status: "ACTIVE" }, 409);
    },
  }
);
