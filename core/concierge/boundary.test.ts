import { expect, it } from "vitest";
import { instantFormConciergeCreateSchema as create } from "./instant_form_concierge_prisma_repository";

const valid = {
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
};
it("accepts a well-formed request before checking boundary cases", () => {
  expect(create.safeParse(valid).success).toBe(true);
});
it.each([
  { leadEmailDomain: "person@domain.example" },
  { assignedOwnerId: "  " },
])("refuses invalid fields %j", (patch) => {
  expect(create.safeParse({ ...valid, ...patch }).success).toBe(false);
});
