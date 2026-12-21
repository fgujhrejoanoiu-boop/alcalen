import { expect, it } from "vitest";
import { multiRegionCreateSchema as create } from "./multi_region_prisma_repository";

const valid = {
  homeRegion: "us-east-1",
  replicaRegions: ["ap-south-1", "eu-central-1"],
  geoDnsPolicy: "latency",
  replicationLagMs: 14,
  edgeToRegionTtfbMs: 42,
  topologyNodes: ["edge-pop", "us-east-1", "eu-central-1", "ap-south-1"],
  topologyEdges: [
    { from: "edge-pop", to: "us-east-1" },
    { from: "us-east-1", to: "eu-central-1" },
    { from: "eu-central-1", to: "ap-south-1" },
  ],
};
it("accepts a well-formed request before checking boundary cases", () => {
  expect(create.safeParse(valid).success).toBe(true);
});
it.each([
  { replicaRegions: [" US-EAST-1 "] },
  { replicaRegions: ["a-1", "A-1"] },
  { homeRegion: "internal/redirect" },
])("refuses invalid fields %j", (patch) => {
  expect(create.safeParse({ ...valid, ...patch }).success).toBe(false);
});
