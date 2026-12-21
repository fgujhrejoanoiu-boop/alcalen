import { expect } from "vitest";
import * as primary from "../../apps/web/app/api/v2/alcalen/active-active-multi-region-geo-replication/route";
import * as alias from "../../apps/web/app/api/v2/alcalen/multi-region/route";
import { runDurabilityChecks } from "./feature-durability";

runDurabilityChecks(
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
  },
  {
    "recomputes edgeToRegionTtfbMs compliance without accepting unauthorized outcomes": async ({
      create,
      patch,
    }) => {
      const row = await create();
      await patch(row, { status: "FAILOVER" }, 400);
      await patch(row, { status: "DRAINING" }, 400);
      const passing = await patch(row, { edgeToRegionTtfbMs: 79 });
      expect(JSON.parse(passing.payloadJson).slaCompliant).toBe(true);
      const breached = await patch(passing, { edgeToRegionTtfbMs: 80 });
      expect(JSON.parse(breached.payloadJson).slaCompliant).toBe(false);
    },
  }
);
