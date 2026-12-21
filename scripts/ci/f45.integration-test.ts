import * as primary from "../../apps/web/app/api/v2/alcalen/atoms-sdk-v2/route";
import * as alias from "../../apps/web/app/api/v2/alcalen/white-label-scheduling-atoms-sdk-v2/route";
import { verifyFeatureRoutes } from "./feature-route-contract";

verifyFeatureRoutes(
  "R18-F45",
  ["atoms-sdk-v2", primary],
  ["white-label-scheduling-atoms-sdk-v2", alias],
  {
    atomId: "booker-slot-picker-v2",
    renderMode: "web_component_shadow_dom",
    allowedOrigin: "https://booking.customer.example",
    themeTokens: { "--alcalen-primary": "#0f172a", "--alcalen-radius": "8px" },
    gzippedBytes: 18400,
    clsScore: 0,
    atomNodes: ["host-shell", "shadow-root", "slot-grid", "confirm-cta"],
    atomEdges: [
      { from: "host-shell", to: "shadow-root" },
      { from: "shadow-root", to: "slot-grid" },
      { from: "slot-grid", to: "confirm-cta" },
    ],
  },
  {
    invalid: [
      [{ allowedOrigin: "https://booking.example/path" }, 400],
      [{ allowedOrigin: "https://partner@booking.example" }, 400],
      [{ themeTokens: { "--bg": "url(https://foreign.invalid)" } }, 400],
    ],
  }
);
