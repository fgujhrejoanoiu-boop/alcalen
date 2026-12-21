import { expect } from "vitest";
import * as alias from "../../apps/web/app/api/v2/alcalen/edge-caching/route";
import * as primary from "../../apps/web/app/api/v2/alcalen/edge-caching-streaming-latency-optimization/route";
import { runDurabilityChecks } from "./feature-durability";

runDurabilityChecks(
  "R18-F21",
  ["edge-caching-streaming-latency-optimization", primary],
  ["edge-caching", alias],
  {
    cacheNamespace: "bookings-edge-v1",
    routePattern: "/api/v2/bookings/*",
    cacheTier: "hybrid_lru_redis",
    streamingMode: "sse",
    baselineP95Ms: 200,
    optimizedP95Ms: 90,
    totalRequests: 1000,
    originFetches: 100,
    cacheHits: 900,
    cacheMisses: 100,
    baseTtlSeconds: 60,
    pipelineNodes: ["edge-lru", "singleflight", "redis-cluster", "origin"],
    pipelineEdges: [
      { from: "edge-lru", to: "singleflight" },
      { from: "singleflight", to: "redis-cluster" },
      { from: "redis-cluster", to: "origin" },
    ],
  },
  {
    invalid: [
      [{ cacheHits: 1001 }, 400],
      [{ originFetches: 2000 }, 400],
      [{ routePattern: "//foreign.invalid" }, 400],
    ],
  },
  {
    "binds cache keys to changed policy and keeps latency and TTL consistent": async ({ create, patch }) => {
      const row = await create({ baseTtlSeconds: 20 });
      const before = JSON.parse(row.payloadJson);
      const next = await patch(row, { baseTtlSeconds: 100, optimizedP95Ms: 201 });
      const after = JSON.parse(next.payloadJson);
      expect(after.slaCompliant).toBe(false);
      expect(after.ttlPolicy.effectiveTtlSeconds).toBeGreaterThan(before.ttlPolicy.effectiveTtlSeconds);
      expect(after.cacheKeyDigest).not.toBe(before.cacheKeyDigest);
      expect(after.singleflight).toEqual(before.singleflight);
    },
  }
);
