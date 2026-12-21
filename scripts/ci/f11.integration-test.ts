import { expect } from "vitest";
import * as primary from "../../apps/web/app/api/v2/alcalen/r07-telemetry-error-usage-metering-hook/route";
import * as alias from "../../apps/web/app/api/v2/alcalen/telemetry-metering/route";
import { runDurabilityChecks } from "./feature-durability";

runDurabilityChecks(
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
  },
  {
    "preserves a normal trace when the latency threshold is crossed and restores the head rate": async ({
      create,
      patch,
    }) => {
      const row = await create({ errorRatePct: 0, hasErrorSpan: false, costAnomalyMultiplier: 1 });
      const updated = await patch(row, { sloLatencyThresholdMs: 120, headSampleRate: 0.5 });
      expect(JSON.parse(updated.payloadJson)).toMatchObject({
        effectiveSampleRate: 1,
        preserveReasons: ["HIGH_LATENCY_SLO_BREACH"],
        retained: true,
      });
      const recovered = await patch(updated, { sloLatencyThresholdMs: 121 });
      expect(JSON.parse(recovered.payloadJson)).toMatchObject({
        effectiveSampleRate: 0.5,
        preserveReasons: [],
      });
    },
  }
);
