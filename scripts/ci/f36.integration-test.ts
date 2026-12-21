import * as primary from "../../apps/web/app/api/v2/alcalen/active-active-multi-region-geo-replication/route";
import * as alias from "../../apps/web/app/api/v2/alcalen/multi-region/route";
import { verifyFeatureRoutes } from "./feature-route-contract";

verifyFeatureRoutes(
  "R18-F36",
  ["active-active-multi-region-geo-replication", primary],
  ["multi-region", alias],
  {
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
  },
  {
    invalid: [
      [{ replicaRegions: [" US-EAST-1 "] }, 400],
      [{ replicaRegions: ["a-1", "A-1"] }, 400],
      [{ homeRegion: "internal/redirect" }, 400],
    ],
  }
);
