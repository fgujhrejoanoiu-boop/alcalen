import * as primary from "../../apps/web/app/api/v2/alcalen/autonomous-agent-v2/route";
import * as alias from "../../apps/web/app/api/v2/alcalen/self-optimizing-autonomous-domain-agent-v2/route";
import { verifyFeatureRoutes } from "./feature-route-contract";

verifyFeatureRoutes(
  "R18-F35",
  ["autonomous-agent-v2", primary],
  ["self-optimizing-autonomous-domain-agent-v2", alias],
  {
    goalPrompt: "Optimize Q4 EMEA panel interview scheduling utilization",
    maxSteps: 6,
    tokenBudget: 12000,
    steps: [
      { stepId: "s1", phase: "plan", toolName: "availability_scan", estimatedTokens: 1400 },
      { stepId: "s2", phase: "act", toolName: "panel_rebalance", estimatedTokens: 1800 },
      { stepId: "s3", phase: "verify", toolName: "sla_check", estimatedTokens: 600 },
    ],
    sandboxSpinUpMs: 740,
  },
  {
    invalid: [
      [{ tokenBudget: 500 }, 422],
      [{ maxSteps: 1 }, 422],
    ],
    excluded: ["Optimize Q4 EMEA"],
  }
);
