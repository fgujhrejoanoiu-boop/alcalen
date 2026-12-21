import { expect, it } from "vitest";
import { r11CrdtCollabCreateSchema as create } from "./r11_crdt_collab_prisma_repository";

const valid = {
  roomId: "schedule-grid-q4",
  localStateVector: { "client-1": 5, "client-2": 2 },
  remoteStateVector: { "client-1": 3, "client-2": 7, "client-3": 4 },
  activeEditors: ["alice", "bob", "carol"],
  propagationLatencyMs: 22,
};
it("accepts a well-formed request before checking boundary cases", () => {
  expect(create.safeParse(valid).success).toBe(true);
});
it.each([
  { activeEditors: ["alice", " alice"] },
  { remoteStateVector: { device: 1e17 } },
  { localStateVector: { constructor: 9 } },
])("refuses invalid fields %j", (patch) => {
  expect(create.safeParse({ ...valid, ...patch }).success).toBe(false);
});
