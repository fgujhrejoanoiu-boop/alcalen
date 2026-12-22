import * as alias from "../../apps/web/app/api/v2/alcalen/multi-host/route";
import * as primary from "../../apps/web/app/api/v2/alcalen/multi-host-collective-panel-booking/route";
import { runDurabilityChecks } from "./feature-durability";

runDurabilityChecks(
  "R18-F03",
  ["multi-host-collective-panel-booking", primary],
  ["multi-host", alias],
  {
    panelName: "Staff Architecture Loop",
    hostIds: ["host-eng-1", "host-eng-2", "host-pm-3"],
    quorumRequired: 2,
    lamportClock: 7,
    dependencyNodes: ["host-eng-1", "host-eng-2", "host-pm-3"],
    dependencyEdges: [
      { from: "host-eng-1", to: "host-eng-2" },
      { from: "host-eng-2", to: "host-pm-3" },
    ],
  },
  {
    invalid: [
      [{ bookingUid: "impossible-panel", quorumRequired: 4 }, 400],
      [{ hostIds: ["a"] }, 400],
      [{ lamportClock: Number.MAX_SAFE_INTEGER }, 400],
    ],
  },
  {
    "cannot convert a quorum preview into an asserted booking or rewrite its clock": async ({
      create,
      patch,
    }) => {
      const saved = await create();
      await patch(saved, { status: "LOCKED" }, 400);
      await patch(saved, { status: "COMPLETED" }, 400);
      await patch(saved, { lamportClock: 1 }, 400);
    },
  }
);
