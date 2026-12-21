import * as primary from "../../apps/web/app/api/v2/alcalen/standalone-web-application/route";
import * as alias from "../../apps/web/app/api/v2/alcalen/web-shell-session/route";
import { verifyFeatureRoutes } from "./feature-route-contract";

verifyFeatureRoutes(
  "R18-F38",
  ["standalone-web-application", primary],
  ["web-shell-session", alias],
  {
    userId: "test-operator",
    activeRoute: "/routing-forms",
    themeTokenSet: "dark",
    commandPaletteEnabled: true,
    standaloneModeVerified: true,
    lcpMs: 740,
    clsScore: 0.01,
    inpMs: 48,
    wcagCriticalViolations: 0,
  },
  {
    invalid: [
      [{ userId: "foreign" }, 403],
      [{ activeRoute: "//foreign.invalid" }, 400],
    ],
  }
);
