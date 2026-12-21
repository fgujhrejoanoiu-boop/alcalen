import * as primary from "../../apps/web/app/api/v2/alcalen/feature-flags/route";
import * as alias from "../../apps/web/app/api/v2/alcalen/r16-feature-flags-controlled-rollout-sdk/route";
import { verifyFeatureRoutes } from "./feature-route-contract";

verifyFeatureRoutes(
  "R18-F25",
  ["feature-flags", primary],
  ["r16-feature-flags-controlled-rollout-sdk", alias],
  {
    flagKey: "checkout-v2",
    subjectKey: "user-42",
    environment: "production",
    rolloutPercentage: 100,
    killSwitchEnabled: false,
    variants: [
      { key: "control", weightBps: 5000 },
      { key: "treatment", weightBps: 5000 },
    ],
    evaluationLatencyMs: 0.7,
    targetingRules: ["region:in", "plan:pro", "plan:pro"],
    prerequisiteNodes: ["auth-flag", "checkout-v2", "ui-banner"],
    prerequisiteEdges: [
      { from: "auth-flag", to: "checkout-v2" },
      { from: "checkout-v2", to: "ui-banner" },
    ],
  },
  {
    invalid: [
      [{ variants: [{ key: "bad", weightBps: 9999 }] }, 400],
      [
        {
          variants: [
            { key: "a", weightBps: 5000 },
            { key: " a", weightBps: 5000 },
          ],
        },
        400,
      ],
    ],
  }
);
