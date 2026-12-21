import * as primary from "../../apps/web/app/api/v2/alcalen/ai-router/route";
import * as alias from "../../apps/web/app/api/v2/alcalen/r38-unified-ai-router-dlp-guardrails/route";
import { verifyFeatureRoutes } from "./feature-route-contract";

verifyFeatureRoutes(
  "R18-F10",
  ["ai-router", primary],
  ["r38-unified-ai-router-dlp-guardrails", alias],
  {
    promptText: "Email bob@corp.io about SSN 987-65-4321",
    maxCostUsdMicros: 5000,
    maxLatencyMs: 600,
    minQualityScore: 0.9,
    dlpMode: "REDACT_STRICT",
  },
  {
    invalid: [
      [{ maxCostUsdMicros: 10 }, 422],
      [{ dlpMode: "BLOCK_ON_PII" }, 403],
    ],
    excluded: ["Email bob", "bob@corp.io", "987-65-4321", "sanitizedPrompt"],
  }
);
