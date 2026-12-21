import { expect, it } from "vitest";
import { desktopSyncCreateSchema as create } from "./desktop_sync_prisma_repository";

const valid = {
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
};
it("accepts a well-formed request before checking boundary cases", () => {
  expect(create.safeParse(valid).success).toBe(true);
});
it.each([
  { keychainProvider: "libsecret" },
  { lastSeq: 97 },
  {
    pendingOps: [
      { opId: "same", seq: 101, kind: "booking_upsert" },
      { opId: "same", seq: 102, kind: "booking_upsert" },
    ],
  },
])("refuses invalid fields %j", (patch) => {
  expect(create.safeParse({ ...valid, ...patch }).success).toBe(false);
});
