import * as primary from "../../apps/web/app/api/v2/alcalen/final-platform-integration/route";
import * as alias from "../../apps/web/app/api/v2/alcalen/platform-integration/route";
import { verifyFeatureRoutes } from "./feature-route-contract";

verifyFeatureRoutes(
  "R18-F40",
  ["final-platform-integration", primary],
  ["platform-integration", alias],
  {
    platformId: "P1_MERIDIAN_REVENUE_OS",
    participatingRepos: ["R12", "R18", "R20", "R22", "R26", "R29"],
    zedToken: "zed_live_2026_12_19_rev991",
    standaloneFallbackReady: true,
    sdkHopOverheadMs: 11,
    fallbackSwitchoverMs: 140,
  },
  {
    invalid: [
      [{ zedToken: "        " }, 400],
      [{ participatingRepos: ["R18", "R18"] }, 400],
      [{ platformId: "UNTRUSTED" }, 400],
    ],
  }
);
