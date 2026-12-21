import { expect } from "vitest";
import * as primary from "../../apps/web/app/api/v2/alcalen/crdt-collab/route";
import * as alias from "../../apps/web/app/api/v2/alcalen/r11-crdt-multiplayer-co-editing-presence/route";
import { runDurabilityChecks } from "./feature-durability";

runDurabilityChecks(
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
  },
  {
    "enforces the measurement boundary before CLOSED and prevents reactivation": async ({
      create,
      patch,
    }) => {
      const row = await create();

      const passing = await patch(row, { propagationLatencyMs: 40 });
      expect(JSON.parse(passing.payloadJson).slaCompliant).toBe(true);
      const breached = await patch(passing, { propagationLatencyMs: 41 });
      expect(JSON.parse(breached.payloadJson).slaCompliant).toBe(false);
      const closed = await patch(breached, { status: "CLOSED" });
      expect(JSON.parse(closed.payloadJson)).toMatchObject({ activeEditorCount: 0, activeEditors: [] });
      await patch(closed, { status: "ACTIVE" }, 409);
    },
  }
);
