import * as alias from "../../apps/web/app/api/v2/alcalen/crm-synced/route";
import * as primary from "../../apps/web/app/api/v2/alcalen/crm-synced-instant-lead-qualification/route";
import { verifyFeatureRoutes } from "./feature-route-contract";

verifyFeatureRoutes(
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
      [{ leadEmail: "invalid" }, 400],
    ],
    excluded: ["vp.sales@enterprise.io"],
  }
);
