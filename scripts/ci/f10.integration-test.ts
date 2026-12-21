import { expect } from "vitest";
import * as primary from "../../apps/web/app/api/v2/alcalen/ai-router/route";
import * as alias from "../../apps/web/app/api/v2/alcalen/r38-unified-ai-router-dlp-guardrails/route";
import { runDurabilityChecks } from "./feature-durability";

runDurabilityChecks(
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
  },
  {
    "suppresses the selected model after a DLP block": async ({ create, patch }) => {
      const saved = await create();
      await patch(saved, { status: "COMPLETED" }, 400);
      const blocked = await patch(saved, { status: "BLOCKED_DLP" });
      expect(JSON.parse(blocked.payloadJson)).toMatchObject({
        blockedByDlp: true,
        selectedModel: null,
        promptHash: null,
      });
      await patch(blocked, { status: "ACTIVE" }, 409);
    },
  }
);
