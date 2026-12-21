import { expect, it } from "vitest";
import { oooAutoReassignHandoffCreateSchema as create } from "./out_of_office_auto_reassign_handoff_prisma_repository";

const valid = {
  primaryHostUserId: "usr-primary-73",
  backupHostUserId: "usr-backup-73",
  oooStartIso: "2027-05-10T08:00:00.000Z",
  oooEndIso: "2027-05-12T08:00:00.000Z",
  affectedBookingCount: 5,
  handoffStrategy: "named_delegate",
  notifyInvitees: true,
  reasonCode: "pto",
};
it("accepts a well-formed request before checking boundary cases", () => {
  expect(create.safeParse(valid).success).toBe(true);
});
it.each([
  { primaryHostUserId: "  " },
  { backupHostUserId: " " },
  { affectedBookingCount: 1e17 },
])("refuses invalid fields %j", (patch) => {
  expect(create.safeParse({ ...valid, ...patch }).success).toBe(false);
});
