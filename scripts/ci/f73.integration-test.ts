import { expect } from "vitest";
import * as primary from "../../apps/web/app/api/v2/alcalen/ooo-handoff/route";
import * as alias from "../../apps/web/app/api/v2/alcalen/out-of-office-auto-reassign-handoff/route";
import { runDurabilityChecks } from "./feature-durability";

runDurabilityChecks(
  "R18-F73",
  ["ooo-handoff", primary],
  ["out-of-office-auto-reassign-handoff", alias],
  {
    primaryHostUserId: "usr-primary-73",
    backupHostUserId: "usr-backup-73",
    oooStartIso: "2027-05-10T08:00:00.000Z",
    oooEndIso: "2027-05-12T08:00:00.000Z",
    affectedBookingCount: 5,
    handoffStrategy: "named_delegate",
    notifyInvitees: true,
    reasonCode: "pto",
  },
  {
    invalid: [
      [{ primaryHostUserId: "  " }, 400],
      [{ backupHostUserId: " " }, 400],
      [{ affectedBookingCount: 1e17 }, 400],
    ],
  },
  {
    "does not authorize a handoff to the same host": async ({ create, patch }) => {
      const record = await create({ backupHostUserId: "usr-primary-73" });
      await patch(record, { status: "REASSIGNED" }, 409);
      await patch(record, { status: "COMPLETED" }, 409);
    },
    "rejects a zero-duration leave window": async ({ create, patch }) => {
      const record = await create({ oooEndIso: "2027-05-10T08:00:00.000Z" });
      await patch(record, { status: "REASSIGNED" }, 409);
    },
    "prevents late reassignment after cancellation": async ({ create, patch }) => {
      const cancelled = await patch(await create(), { status: "CANCELLED" });
      await patch(cancelled, { status: "REASSIGNED" }, 409);
    },
    "refreshes signed counts and freezes completed handoffs": async ({ create, patch }) => {
      const record = await create();
      const edited = await patch(record, { status: "REASSIGNED", affectedBookingCount: 4 });
      expect(JSON.parse(edited.payloadJson).handoffSignature).not.toBe(
        JSON.parse(record.payloadJson).handoffSignature
      );
      const done = await patch(edited, { status: "COMPLETED" });
      await patch(done, { affectedBookingCount: 6 }, 409);
    },
  }
);
