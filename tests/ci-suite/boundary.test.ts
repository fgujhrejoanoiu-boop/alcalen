import { expect, it } from "vitest";
import { ciQualityCreateSchema as create } from "./ci_quality_suite_prisma_repository";

const valid = {
  pipelineId: "gh-actions-901",
  commitSha: "e6dda14c7f",
  contractTestsPassed: 42,
  contractTestsTotal: 42,
  idorFuzzCasesPassed: 100,
  idorFuzzCasesTotal: 100,
  schemaDriftCount: 0,
  runtimeSeconds: 210,
};
it("accepts a well-formed request before checking boundary cases", () => {
  expect(create.safeParse(valid).success).toBe(true);
});
it.each([
  { contractTestsPassed: 43 },
  { contractTestsTotal: 0 },
  { idorFuzzCasesPassed: 101 },
])("refuses invalid fields %j", (patch) => {
  expect(create.safeParse({ ...valid, ...patch }).success).toBe(false);
});
