import { expect, it } from "vitest";
import {
  r38AiRouterCreateSchema,
  redactPromptDlp,
  selectParetoModel,
} from "./r38_ai_router_prisma_repository";

const input = r38AiRouterCreateSchema.parse({ promptText: "ordinary prompt" });
it.each([
  { maxCostUsdMicros: 499 },
  { maxLatencyMs: 179 },
  { minQualityScore: 1 },
])("refuses an unsatisfiable budget %j", (limits) => {
  expect(() => selectParetoModel({ ...input, ...limits }, false)).toThrow(/No model/);
});
it("cannot route on provider degradation", () => {
  expect(() => selectParetoModel(input, true)).toThrow(/unavailable/);
});
it("recognizes formatted and full-width card digits", () => {
  const result = redactPromptDlp("card ４１１１ １１１１ １１１１ １１１１");
  expect(result.sanitized).toBe("card [REDACTED_PAN]");
  expect(result.piiFindings).toBe(1);
});
