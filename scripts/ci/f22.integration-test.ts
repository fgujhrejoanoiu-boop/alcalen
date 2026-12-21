import * as primary from "../../apps/web/app/api/v2/alcalen/crdt-collab/route";
import * as alias from "../../apps/web/app/api/v2/alcalen/r11-crdt-multiplayer-co-editing-presence/route";
import { verifyFeatureRoutes } from "./feature-route-contract";

verifyFeatureRoutes(
  "R18-F22",
  ["crdt-collab", primary],
  ["r11-crdt-multiplayer-co-editing-presence", alias],
  {
    roomId: "schedule-grid-q4",
    localStateVector: { "client-1": 5, "client-2": 2 },
    remoteStateVector: { "client-1": 3, "client-2": 7, "client-3": 4 },
    activeEditors: ["alice", "bob", "carol"],
    propagationLatencyMs: 22,
  },
  {
    invalid: [
      [{ activeEditors: ["alice", " alice"] }, 400],
      [{ remoteStateVector: { device: 1e17 } }, 400],
      [{ localStateVector: { constructor: 9 } }, 400],
    ],
  }
);
