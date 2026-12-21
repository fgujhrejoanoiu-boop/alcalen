import * as primary from "../../apps/web/app/api/v2/alcalen/ooo-handoff/route";
import * as alias from "../../apps/web/app/api/v2/alcalen/out-of-office-auto-reassign-handoff/route";
import { verifyFeatureRoutes } from "./feature-route-contract";

verifyFeatureRoutes(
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
  }
);
