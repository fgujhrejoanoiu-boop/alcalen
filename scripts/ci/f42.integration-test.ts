import * as primary from "../../apps/web/app/api/v2/alcalen/account-ownership-territory-router/route";
import * as alias from "../../apps/web/app/api/v2/alcalen/territory-router/route";
import { verifyFeatureRoutes } from "./feature-route-contract";

verifyFeatureRoutes(
  "R18-F42",
  ["account-ownership-territory-router", primary],
  ["territory-router", alias],
  {
    accountDomain: "Enterprise-Example.io",
    geoRegion: "NA",
    firmographicTier: "enterprise",
    ownerAeId: "ae-na-west-14",
    crmDeltaCursor: "crm-cur-2026-09",
    routeAccuracyPct: 99.9,
    territoryNodes: ["crm-ingest", "geo-matcher", "ae-owner"],
    territoryEdges: [
      { from: "crm-ingest", to: "geo-matcher" },
      { from: "geo-matcher", to: "ae-owner" },
    ],
  },
  {
    invalid: [
      [{ accountDomain: "https://untrusted.invalid" }, 400],
      [{ ownerAeId: "  " }, 400],
      [{ crmDeltaCursor: " " }, 400],
    ],
  }
);
