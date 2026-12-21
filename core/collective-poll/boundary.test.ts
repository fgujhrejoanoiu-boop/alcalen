import { expect, it } from "vitest";
import {
  collectivePollConsensusCreateSchema as create,
  evaluateCollectivePollConsensus,
} from "./collective_poll_external_consensus_prisma_repository";

const valid = {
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
};
it("accepts a well-formed request before checking boundary cases", () => {
  expect(create.safeParse(valid).success).toBe(true);
});
it.each([
  { requiredQuorum: 7 },
  { deadlineIso: "2027-05-01T00:00:00Z" },
  { candidateSlots: [{ slotIso: "2027-04-02T12:00:00Z", yesVotes: 7 }] },
])("refuses invalid fields %j", (patch) => {
  expect(create.safeParse({ ...valid, ...patch }).success).toBe(false);
});
it("selects the earliest tied instant even when all scores are negative", () => {
  const input = create.parse({
    ...valid,
    candidateSlots: ["2027-04-02T10:00:00Z", "2027-04-01T10:00:00Z"].map((slotIso) => ({
      slotIso,
      yesVotes: 0,
      noVotes: 4,
    })),
  });
  const first = evaluateCollectivePollConsensus("org", input, "s");
  expect(first.winningScore).toBe(-4);
  expect(first.winningSlotIso).toBe("2027-04-01T10:00:00Z");
  expect(
    evaluateCollectivePollConsensus("org", { ...input, candidateSlots: input.candidateSlots.reverse() }, "s")
  ).toEqual(first);
});
