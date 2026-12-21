import * as primary from "../../apps/web/app/api/v2/alcalen/desktop-sync/route";
import * as alias from "../../apps/web/app/api/v2/alcalen/standalone-desktop-application/route";
import { verifyFeatureRoutes } from "./feature-route-contract";

verifyFeatureRoutes(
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
  }
);
