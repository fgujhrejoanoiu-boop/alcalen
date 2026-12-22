import { expect, it } from "vitest";
import {
  evaluateBoundedPlanGraph,
  autonomousAgentV2CreateSchema as schema,
  autonomousAgentV2UpdateSchema as update,
} from "./autonomous_agent_v2_prisma_repository";

const step = { stepId: "step", toolName: "calendar", estimatedTokens: 500, phase: "act" as const };
it("distinguishes exact bounds from overspend", () => {
  expect(evaluateBoundedPlanGraph([step], 1, 500).withinBounds).toBe(true);
  expect(evaluateBoundedPlanGraph([step], 1, 499).withinBounds).toBe(false);
});
it("rejects duplicate step identities and forged completion", () => {
  expect(schema.safeParse({ goalPrompt: "book meeting", steps: [step, step] }).success).toBe(false);
  expect(update.safeParse({ id: "i", expectedVersion: 1, status: "COMPLETED" }).success).toBe(false);
});
