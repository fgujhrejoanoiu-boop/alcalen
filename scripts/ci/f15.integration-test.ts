import { expect } from "vitest";
import * as primary from "../../apps/web/app/api/v2/alcalen/automated-contract-load-regression-ci-suite/route";
import * as alias from "../../apps/web/app/api/v2/alcalen/ci-quality-suite/route";
import { runDurabilityChecks } from "./feature-durability";

runDurabilityChecks(
  "R18-F15",
  ["automated-contract-load-regression-ci-suite", primary],
  ["ci-quality-suite", alias],
  {
    pipelineId: "gh-actions-901",
    commitSha: "e6dda14c7f",
    contractTestsPassed: 42,
    contractTestsTotal: 42,
    idorFuzzCasesPassed: 100,
    idorFuzzCasesTotal: 100,
    schemaDriftCount: 0,
    runtimeSeconds: 210,
  },
  {
    invalid: [
      [{ contractTestsPassed: 43 }, 400],
      [{ contractTestsTotal: 0 }, 400],
      [{ idorFuzzCasesPassed: 101 }, 400],
    ],
  },
  {
    "prevents reactivation after FAILED_GATE": async ({ create, patch }) => {
      const row = await create();
      await patch(row, { schemaDriftCount: 0 }, 400);
      await patch(row, { status: "PASSED" }, 400);
      expect(JSON.parse(row.payloadJson).gateDecision).toBe("UNVERIFIED");
      const closed = await patch(row, { status: "FAILED_GATE" });
      expect(closed.status).toBe("FAILED_GATE");
      expect(JSON.parse(closed.payloadJson)).toMatchObject({
        gateDecision: "FAILED_GATE",
        snapshotDigest: null,
        hermeticFixturesVerified: false,
      });
      await patch(closed, { status: "ACTIVE" }, 409);
    },
  }
);
