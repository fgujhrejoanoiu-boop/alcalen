import * as alias from "../../apps/web/app/api/v2/alcalen/weighted/route";
import * as primary from "../../apps/web/app/api/v2/alcalen/weighted-round-robin-sla-routing/route";
import { runDurabilityChecks } from "./feature-durability";

runDurabilityChecks(
  "R18-F01",
  ["weighted-round-robin-sla-routing", primary],
  ["weighted", alias],
  {
    poolName: "enterprise-inbound",
    hosts: [
      { hostId: "h1", weight: 5, slaResponseMs: 100 },
      { hostId: "h2", weight: 10, slaResponseMs: 110 },
    ],
    slaTargetMs: 180,
    pipelineNodes: ["intake", "score", "assign"],
    pipelineEdges: [
      { from: "intake", to: "score" },
      { from: "score", to: "assign" },
    ],
  },
  {
    invalid: [
      [{ hosts: [] }, 400],
      [{ poolName: "   " }, 400],
    ],
  },
  {
    "requires a new selection when the SLA changes": async ({ create, patch }) => {
      const saved = await create();
      await patch(saved, { slaTargetMs: 75 }, 400);
    },
  }
);
