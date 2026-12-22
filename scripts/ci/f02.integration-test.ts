import { expect } from "vitest";
import * as alias from "../../apps/web/app/api/v2/alcalen/crm-synced/route";
import * as primary from "../../apps/web/app/api/v2/alcalen/crm-synced-instant-lead-qualification/route";
import { runDurabilityChecks } from "./feature-durability";

runDurabilityChecks(
  "R18-F02",
  ["crm-synced-instant-lead-qualification", primary],
  ["crm-synced", alias],
  {
    leadEmail: "vp.sales@enterprise.io",
    companyDomain: "enterprise.io",
    crmProvider: "salesforce",
    annualContractValueUsd: 120000,
    routingNodes: ["enrich", "score", "route"],
    routingEdges: [
      { from: "enrich", to: "score" },
      { from: "score", to: "route" },
    ],
  },
  {
    invalid: [
      [{ spamScore: 101 }, 400],
      [{ gdprConsentGranted: false }, 403],
      [{ spamScore: 50 }, 403],
      [{ bookingUid: "book-1", crmProvider: "hubspot" }, 403],
      [{ bookingUid: "book-1", gdprConsentGranted: true, consentVersion: "policy-v2" }, 422],
      [
        {
          bookingUid: "book-1",
          crmProvider: "hubspot",
          gdprConsentGranted: true,
          consentVersion: "policy-v2",
          companyDomain: "other.invalid",
        },
        422,
      ],
      [{ leadEmail: "invalid" }, 400],
    ],
    excluded: ["vp.sales@enterprise.io"],
  },
  {
    "opt-out removes the lead identifier and retires the dispatch decision": async ({ create, patch }) => {
      const saved = await create();
      await patch(saved, { qualificationTier: "ENTERPRISE" }, 400);
      await patch(saved, { status: "QUALIFIED" }, 400);
      const denied = await patch(saved, { gdprConsentGranted: false });
      expect(denied.status).toBe("DISQUALIFIED");
      expect(JSON.parse(denied.payloadJson)).toMatchObject({
        leadHash: null,
        decision: "blocked",
        ownerUserId: null,
        gdprConsentGranted: false,
        verifiedAt: null,
        bookingUid: null,
      });
      await patch(denied, { status: "ACTIVE" }, 409);
      await patch(denied, { gdprConsentGranted: true }, 400);
    },
  }
);
