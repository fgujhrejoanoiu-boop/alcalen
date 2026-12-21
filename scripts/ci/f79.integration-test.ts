import * as primary from "../../apps/web/app/api/v2/alcalen/open-weight-ai-model-registry/route";
import * as alias from "../../apps/web/app/api/v2/alcalen/open-weight-ai-model-research/route";
import { verifyFeatureRoutes } from "./feature-route-contract";

verifyFeatureRoutes(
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
  }
);
