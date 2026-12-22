import { expect } from "vitest";
import * as alias from "../../apps/web/app/api/v2/alcalen/collective-poll/route";
import * as primary from "../../apps/web/app/api/v2/alcalen/collective-poll-external-consensus/route";
import { runDurabilityChecks } from "./feature-durability";

runDurabilityChecks(
  "R18-F66",
  ["collective-poll-external-consensus", primary],
  ["collective-poll", alias],
  {
    pollTitle: "Q2 Board Strategy Review",
    organizerUserId: "usr-org-66",
    requiredQuorum: 4,
    externalParticipantCount: 6,
    candidateSlots: [
      { slotIso: "2027-04-01T14:00:00.000Z", yesVotes: 2, ifNeedBeVotes: 1, noVotes: 1 },
      { slotIso: "2027-04-02T15:00:00.000Z", yesVotes: 5, ifNeedBeVotes: 1, noVotes: 0 },
    ],
    autoBookOnQuorum: true,
    deadlineIso: "2027-03-28T23:59:59.000Z",
  },
  {
    invalid: [
      [{ requiredQuorum: 7 }, 400],
      [{ deadlineIso: "2027-05-01T00:00:00Z" }, 400],
      [{ candidateSlots: [{ slotIso: "2027-04-02T12:00:00Z", yesVotes: 7 }] }, 400],
    ],
  },
  {
    "prevents reactivation after CLOSED": async ({ create, patch }) => {
      const row = await create();
      await patch(row, { status: "BOOKED" }, 400);
      await patch(row, { status: "QUORUM_REACHED" }, 400);
      await patch(row, { autoBookOnQuorum: true }, 400);
      const closed = await patch(row, { status: "CLOSED" });
      expect(closed.status).toBe("CLOSED");
      expect(JSON.parse(closed.payloadJson)).toMatchObject({
        winningSlotIso: null,
        quorumSatisfied: false,
        autoBookOnQuorum: false,
        consensusSignature: null,
      });
      await patch(closed, { status: "ACTIVE" }, 409);
    },
  }
);
