import { expect, it } from "vitest";
import { r07TelemetryCreateSchema as create } from "./r07_telemetry_prisma_repository";

const valid = {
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
};
it("accepts a well-formed request before checking boundary cases", () => {
  expect(create.safeParse(valid).success).toBe(true);
});
it.each([
  { spanCount: 0 },
  { meteringUnits: 1e17 },
  { headSampleRate: 0 },
])("refuses invalid fields %j", (patch) => {
  expect(create.safeParse({ ...valid, ...patch }).success).toBe(false);
});
