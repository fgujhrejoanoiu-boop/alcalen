import * as alias from "../../apps/web/app/api/v2/alcalen/multi-host/route";
import * as primary from "../../apps/web/app/api/v2/alcalen/multi-host-collective-panel-booking/route";
import { verifyFeatureRoutes } from "./feature-route-contract";

verifyFeatureRoutes(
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
    ],
  }
);
