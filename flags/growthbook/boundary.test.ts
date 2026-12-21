import { expect, it } from "vitest";
import { r16FeatureFlagCreateSchema as create } from "./r16_feature_flags_prisma_repository";

const valid = {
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
};
it("accepts a well-formed request before checking boundary cases", () => {
  expect(create.safeParse(valid).success).toBe(true);
});
it.each([
  { variants: [{ key: "bad", weightBps: 9999 }] },
  {
    variants: [
      { key: "a", weightBps: 5000 },
      { key: " a", weightBps: 5000 },
    ],
  },
])("refuses invalid fields %j", (patch) => {
  expect(create.safeParse({ ...valid, ...patch }).success).toBe(false);
});
