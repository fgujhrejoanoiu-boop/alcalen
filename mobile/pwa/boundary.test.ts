import { expect, it } from "vitest";
import { offlinePwaCreateSchema, reconcileOfflineMutations } from "./offline_pwa_prisma_repository";

const op = { opId: "a", entityId: "x", seq: 1, action: "upsert" as const };
const parse = (pendingMutations: unknown[]) =>
  offlinePwaCreateSchema.safeParse({
    pendingMutations,
    deviceId: "device",
    storageEngine: "indexeddb",
    lastSyncedSeq: 0,
  });
it("accepts exact duplicates but refuses changed replays and sequence gaps", () => {
  expect(parse([op, op]).success).toBe(true);
  expect(reconcileOfflineMutations(0, [op, op]).acceptedCount).toBe(1);
  for (const change of [{ action: "delete" }, { opId: "b" }, { seq: 3, opId: "b" }])
    expect(parse([op, { ...op, ...change }]).success).toBe(false);
});
it("reorders survivors by sequence after supersession", () => {
  const b = { ...op, opId: "b", entityId: "y", seq: 2 },
    c = { ...op, opId: "c", seq: 3, action: "delete" as const };
  expect(reconcileOfflineMutations(0, [c, b, op]).effectiveOps).toEqual([b, c]);
});
