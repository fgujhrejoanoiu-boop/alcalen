import { expect, it } from "vitest";
import { edgeCachingCreateSchema as create } from "./edge_caching_prisma_repository";

const valid = {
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
};
it("accepts a well-formed request before checking boundary cases", () => {
  expect(create.safeParse(valid).success).toBe(true);
});
it.each([
  { cacheHits: 1001 },
  { originFetches: 2000 },
  { routePattern: "//foreign.invalid" },
])("refuses invalid fields %j", (patch) => {
  expect(create.safeParse({ ...valid, ...patch }).success).toBe(false);
});
