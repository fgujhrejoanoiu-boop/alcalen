import { expect } from "vitest";
import * as primary from "../../apps/web/app/api/v2/alcalen/offline-first-responsive-pwa-push-alerts/route";
import * as alias from "../../apps/web/app/api/v2/alcalen/offline-pwa/route";
import { runDurabilityChecks } from "./feature-durability";

runDurabilityChecks(
  "R18-F34",
  ["offline-first-responsive-pwa-push-alerts", primary],
  ["offline-pwa", alias],
  {
    deviceId: "dev-iphone-16-pro",
    storageEngine: "opfs",
    lastSyncedSeq: 40,
    pendingMutations: [
      { opId: "m-40", entityId: "note-1", seq: 40, action: "upsert" },
      { opId: "m-41", entityId: "note-2", seq: 41, action: "upsert" },
      { opId: "m-42", entityId: "note-2", seq: 42, action: "delete" },
    ],
    vapidPushEndpoint: "https://push.alcalen.test/v1/subscriptions/abc123",
    lighthousePwaScore: 98,
    syncNodes: ["queue", "reconcile", "ack"],
    syncEdges: [
      { from: "queue", to: "reconcile" },
      { from: "reconcile", to: "ack" },
    ],
  },
  { invalid: [[{ lastSyncedSeq: 37 }, 400]], excluded: ["https://push.alcalen.test"] },
  {
    "rejects a false acknowledgement and recalculates score at the inclusive boundary": async ({
      create,
      patch,
    }) => {
      const row = await create();
      await patch(row, { status: "SYNCED" }, 409);
      const pending = await patch(row, { status: "CONFLICT_QUEUED", lighthousePwaScore: 94 });
      expect(JSON.parse(pending.payloadJson).slaCompliant).toBe(false);
      const passing = await patch(pending, { lighthousePwaScore: 95 });
      expect(JSON.parse(passing.payloadJson).slaCompliant).toBe(true);
    },
    "permits an acknowledgement where no operations conflict": async ({ create, patch }) => {
      const row = await create({
        pendingMutations: [{ opId: "m-41", entityId: "note-1", seq: 41, action: "upsert" }],
      });
      expect((await patch(row, { status: "SYNCED" })).status).toBe("SYNCED");
    },
  }
);
