import { expect } from "vitest";
import * as primary from "../../apps/web/app/api/v2/alcalen/desktop-sync/route";
import * as alias from "../../apps/web/app/api/v2/alcalen/standalone-desktop-application/route";
import { runDurabilityChecks } from "./feature-durability";

runDurabilityChecks(
  "R18-F39",
  ["desktop-sync", primary],
  ["standalone-desktop-application", alias],
  {
    deviceId: "macbook-pro-m4-01",
    platformOs: "macos",
    airGappedMode: false,
    keychainProvider: "apple_keychain",
    lastSeq: 100,
    pendingOps: [
      { opId: "dop-100", seq: 100, kind: "booking_upsert" },
      { opId: "dop-101", seq: 101, kind: "availability_update" },
      { opId: "dop-102", seq: 102, kind: "booking_upsert" },
    ],
    coldLaunchMs: 640,
    idleRamMb: 118,
    syncNodes: ["sqlcipher", "delta_merge", "ack"],
    syncEdges: [
      { from: "sqlcipher", to: "delta_merge" },
      { from: "delta_merge", to: "ack" },
    ],
  },
  {
    invalid: [
      [{ keychainProvider: "libsecret" }, 400],
      [{ lastSeq: 97 }, 400],
      [
        {
          pendingOps: [
            { opId: "same", seq: 101, kind: "booking_upsert" },
            { opId: "same", seq: 102, kind: "booking_upsert" },
          ],
        },
        400,
      ],
    ],
  },
  {
    "checks launch and memory limits independently without accepting device assertions": async ({
      create,
      patch,
    }) => {
      const row = await create();
      await patch(row, { status: "SYNCED" }, 400);
      await patch(row, { status: "AIR_GAPPED" }, 400);
      const cold = await patch(row, { coldLaunchMs: 1500 });
      expect(JSON.parse(cold.payloadJson).slaCompliant).toBe(false);
      const memory = await patch(cold, { coldLaunchMs: 1499, idleRamMb: 180 });
      expect(JSON.parse(memory.payloadJson).slaCompliant).toBe(false);
      const ok = await patch(memory, { idleRamMb: 179 });
      expect(JSON.parse(ok.payloadJson).slaCompliant).toBe(true);
    },
  }
);
