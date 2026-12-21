import * as primary from "../../apps/web/app/api/v2/alcalen/cross-org-federated-sharing-data-marketplace/route";
import * as alias from "../../apps/web/app/api/v2/alcalen/federation-marketplace/route";
import { verifyFeatureRoutes } from "./feature-route-contract";

verifyFeatureRoutes(
  "R18-F37",
  ["cross-org-federated-sharing-data-marketplace", primary],
  ["federation-marketplace", alias],
  {
    partnerOrgId: "org-partner-meridian-eu",
    offeredCapabilities: ["telemetry.read", "calendar.freebusy", "schema.export"],
    requestedCapabilities: ["schema.export", "calendar.freebusy", "pii.raw"],
    negotiationLatencyMs: 22,
    fedNodes: ["origin-org", "gateway", "partner-org"],
    fedEdges: [
      { from: "origin-org", to: "gateway" },
      { from: "gateway", to: "partner-org" },
    ],
  }
);
