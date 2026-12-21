import * as primary from "../../apps/web/app/api/v2/alcalen/automated-contract-load-regression-ci-suite/route";
import * as alias from "../../apps/web/app/api/v2/alcalen/ci-quality-suite/route";
import { verifyFeatureRoutes } from "./feature-route-contract";

verifyFeatureRoutes(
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
  }
);
