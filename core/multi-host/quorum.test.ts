import { expect, it } from "vitest";
import { evaluateQuorum, panelConstraints } from "./quorum";

const request = {
  requiredHostIds: ["1"],
  attendeeCount: 3,
  requiredEquipment: ["screen"],
  rooms: [4, 3, 2].map((capacity) => ({
    capacity,
    roomId: String(capacity),
    available: true,
    equipmentTags: ["screen"],
  })),
  votes: [{ participantId: "p", vote: "yes" }],
  requiredVotes: 1,
};
it("requires the interviewer and selects the smallest equipped room", () => {
  const c = panelConstraints.parse(request);
  expect(evaluateQuorum(["2", "1", "3"], 2, c)).toMatchObject({
    selectedHostIds: ["1", "2"],
    quorumSatisfied: true,
    proposedRoomId: "3",
  });
  expect(evaluateQuorum(["2", "3"], 2, c).quorumSatisfied).toBe(false);
});
it("does not count conditional votes or duplicate identities", () => {
  const votes = [{ participantId: "p", vote: "if-needed" }];
  expect(evaluateQuorum(["1", "2"], 2, panelConstraints.parse({ ...request, votes })).quorumSatisfied).toBe(
    false
  );
  expect(panelConstraints.safeParse({ ...request, votes: [...votes, ...votes] }).success).toBe(false);
});
it("rejects quorum loss and missing equipment", () => {
  expect(evaluateQuorum(["1"], 2).quorumSatisfied).toBe(false);
  expect(
    evaluateQuorum(["1", "2"], 2, panelConstraints.parse({ ...request, requiredEquipment: ["mic"] }))
      .quorumSatisfied
  ).toBe(false);
});
