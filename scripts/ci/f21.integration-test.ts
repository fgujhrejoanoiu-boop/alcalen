import * as alias from "../../apps/web/app/api/v2/alcalen/edge-caching/route";
import * as primary from "../../apps/web/app/api/v2/alcalen/edge-caching-streaming-latency-optimization/route";
import { verifyFeatureRoutes } from "./feature-route-contract";

verifyFeatureRoutes(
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
  }
);
