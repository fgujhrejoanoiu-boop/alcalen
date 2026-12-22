import { expect } from "vitest";
import * as primary from "../../apps/web/app/api/v2/alcalen/open-weight-ai-model-registry/route";
import * as alias from "../../apps/web/app/api/v2/alcalen/open-weight-ai-model-research/route";
import { runDurabilityChecks } from "./feature-durability";

runDurabilityChecks(
  "R18-F79",
  ["open-weight-ai-model-registry", primary],
  ["open-weight-ai-model-research", alias],
  {
    deploymentCombo: "enterprise_l40s",
    selectedModels: ["Qwen3-30B-A3B", "Qwen3.5-9B", "LightGBM", "Chronos-2", "Qwen3Guard-Stream"],
    sglangFsmJsonEnabled: true,
    estimatedCostPer1kBookingsUsd: 0.14,
    targetGrossMarginPct: 96.4,
  },
  {
    invalid: [
      [{ selectedModels: ["constructor"] }, 400],
      [{ selectedModels: ["TabPFN-3.5"] }, 400],
      [{ selectedModels: ["unregistered"] }, 400],
    ],
  },
  {
    "re-evaluates cost limits and cannot reinstate a quarantined model": async ({ create, patch }) => {
      const row = await create();
      const pass = await patch(row, { estimatedCostPer1kBookingsUsd: 0.18 });
      expect(JSON.parse(pass.payloadJson).unitEconomicsSlaMet).toBe(true);
      const miss = await patch(pass, { estimatedCostPer1kBookingsUsd: 0.19 });
      const value = JSON.parse(miss.payloadJson);
      expect(value.unitEconomicsSlaMet).toBe(false);
      expect(value.attestationSignature).not.toBe(JSON.parse(pass.payloadJson).attestationSignature);
      const denied = await patch(miss, { status: "QUARANTINED" });
      expect(JSON.parse(denied.payloadJson)).toMatchObject({
        catalogPolicyMatched: false,
        commercialLicenseVerified: false,
        attestationSignature: null,
      });
      await patch(denied, { status: "BENCHMARKING" }, 409);
    },
  }
);
