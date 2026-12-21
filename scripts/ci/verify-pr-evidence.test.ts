import { describe, expect, it } from "vitest";
// @ts-expect-error ESM helper script without .d.ts
import { validateDiffText, validatePrBody, validateTestReport } from "./verify-pr-evidence.mjs";

const VALID_PR_BODY = `
## Summary
Implemented fail-closed authentication guard and verification gate.

## Tracker Reference
Part of #1 (R18-F01)

## Verification Evidence
- Biome check: 0 errors, 0 warnings
- TypeScript strict check: 0 errors
- Vitest JSON report: 100% passed, 0 skipped

## Negative-Case & Security Proof
- Verified 401 on missing/spoofed credentials and 403 on cross-tenant IDOR access.

## Checklist
- [x] Zero lint errors and zero warnings
- [x] Zero skipped tests
- [x] No Closes/Fixes on master tracker issues
`;

describe("verify-pr-evidence", () => {
  it("accepts a compliant PR body, clean diff, and 100% passing test report", () => {
    expect(validatePrBody(VALID_PR_BODY)).toEqual([]);
    expect(
      validateDiffText(
        "+++ b/core/weighted/service.ts\n+const hash = createHmac('sha256', secret).update(data).digest('hex');\n"
      )
    ).toEqual([]);
    expect(
      validateTestReport({
        success: true,
        numTotalTests: 12,
        numPassedTests: 12,
        numFailedTests: 0,
        numPendingTests: 0,
        numTodoTests: 0,
      })
    ).toEqual([]);
  });

  it("blocks PR bodies that auto-close master tracker issues #1 or #2", () => {
    const badBody = VALID_PR_BODY.replace("Part of #1 (R18-F01)", "Closes #1");
    const errors = validatePrBody(badBody);
    expect(errors.some((e: string) => e.includes("master tracker #1"))).toBe(true);
  });

  it("blocks PR bodies with unchecked checklist items or missing sections", () => {
    const badBody = VALID_PR_BODY.replace("- [x] Zero skipped tests", "- [ ] Zero skipped tests");
    const errors = validatePrBody(badBody);
    expect(errors.some((e: string) => e.includes("unchecked item"))).toBe(true);
  });

  it("blocks diffs introducing skipped tests, continue-on-error, spoofable headers, or weak hashes", () => {
    const badDiff = [
      "+++ b/core/example/service.ts",
      "+it.skip('broken test', () => {});",
      "+const roles = req.headers['x-actor-roles'];",
      "+const h = createHash('md5').update(x).digest('hex');",
      "+// TODO: finish later",
      "+++ b/.github/workflows/ci.yml",
      "+      continue-on-error: true",
    ].join("\n");

    const errors = validateDiffText(badDiff);
    expect(errors.length).toBeGreaterThanOrEqual(5);
  });

  it("blocks empty, failing, or skipped JSON test reports", () => {
    expect(validateTestReport({ success: true, numTotalTests: 0, numPassedTests: 0 }).length).toBeGreaterThan(
      0
    );
    expect(
      validateTestReport({
        success: true,
        numTotalTests: 5,
        numPassedTests: 4,
        numFailedTests: 0,
        numPendingTests: 1,
      }).length
    ).toBeGreaterThan(0);
    expect(
      validateTestReport({
        success: false,
        numTotalTests: 5,
        numPassedTests: 4,
        numFailedTests: 1,
        numPendingTests: 0,
      }).length
    ).toBeGreaterThan(0);
  });
});
