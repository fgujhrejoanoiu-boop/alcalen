import * as alias from "../../apps/web/app/api/v2/alcalen/collective-poll/route";
import * as primary from "../../apps/web/app/api/v2/alcalen/collective-poll-external-consensus/route";
import { verifyFeatureRoutes } from "./feature-route-contract";

verifyFeatureRoutes(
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
  }
);
