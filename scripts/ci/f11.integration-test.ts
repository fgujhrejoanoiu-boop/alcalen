import * as primary from "../../apps/web/app/api/v2/alcalen/r07-telemetry-error-usage-metering-hook/route";
import * as alias from "../../apps/web/app/api/v2/alcalen/telemetry-metering/route";
import { verifyFeatureRoutes } from "./feature-route-contract";

verifyFeatureRoutes(
  "R18-F11",
  ["r07-telemetry-error-usage-metering-hook", primary],
  ["telemetry-metering", alias],
  {
    serviceName: "otel-collector",
    traceId: "trace-f11-error-1001",
    spanCount: 18,
    errorRatePct: 4.2,
    hasErrorSpan: true,
    p95LatencyMs: 120,
    sloLatencyThresholdMs: 250,
    costAnomalyMultiplier: 1.75,
    headSampleRate: 0.05,
    meteringUnits: 10,
    telemetryDag: {
      nodes: ["ingest", "tail-sampler", "meter-sink"],
      edges: [
        { from: "ingest", to: "tail-sampler" },
        { from: "tail-sampler", to: "meter-sink" },
      ],
    },
  },
  {
    invalid: [
      [{ spanCount: 0 }, 400],
      [{ meteringUnits: 1e17 }, 400],
      [{ headSampleRate: 0 }, 400],
    ],
  }
);
