import { expect } from "vitest";
import * as primary from "../../apps/web/app/api/v2/alcalen/feature-flags/route";
import * as alias from "../../apps/web/app/api/v2/alcalen/r16-feature-flags-controlled-rollout-sdk/route";
import { runDurabilityChecks } from "./feature-durability";

runDurabilityChecks(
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
  },
  {
    "kill and restore preserve bucket identity without reviving an archived flag": async ({
      create,
      patch,
    }) => {
      const row = await create();
      const before = JSON.parse(row.payloadJson);
      const off = await patch(row, { status: "KILLED" });
      const current = JSON.parse(off.payloadJson);
      expect(current).toMatchObject({
        assignedVariant: "control",
        killSwitchApplied: true,
        inRollout: false,
        bucket: before.bucket,
      });
      expect(current.evaluationManifestDigest).not.toBe(before.evaluationManifestDigest);
      await patch(off, { status: "ROLLED_OUT" }, 409);
      const on = await patch(off, { status: "ROLLED_OUT", killSwitchEnabled: false });
      expect(JSON.parse(on.payloadJson)).toMatchObject({
        assignedVariant: before.assignedVariant,
        inRollout: true,
        bucket: before.bucket,
      });
      const archived = await patch(on, { status: "ARCHIVED" });
      await patch(archived, { status: "ACTIVE" }, 409);
    },
  }
);
