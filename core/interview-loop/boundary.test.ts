import { expect, it } from "vitest";
import { interviewLoopCreateSchema as create } from "./interview_loop_solver_prisma_repository";

const valid = {
  requisitionId: "REQ-STAFF-ENG-2026",
  candidateRefHash: "cand_sha256_9981aa22cc44",
  panels: [
    { panelId: "p1", leadInterviewerId: "i1", shadowInterviewerId: "i2", durationMinutes: 45 },
    { panelId: "p2", leadInterviewerId: "i3", durationMinutes: 45 },
    { panelId: "p3", leadInterviewerId: "i4", durationMinutes: 60 },
  ],
  breakMinutesBetweenPanels: 15,
  candidatePiiTtlDays: 30,
  solveLatencyMs: 142,
};
it("accepts a well-formed request before checking boundary cases", () => {
  expect(create.safeParse(valid).success).toBe(true);
});
it.each([
  { panels: [{ panelId: "p", leadInterviewerId: "a", shadowInterviewerId: "a", durationMinutes: 15 }] },
  {
    panels: [
      { panelId: "p", leadInterviewerId: "a", durationMinutes: 15 },
      { panelId: "p", leadInterviewerId: "b", durationMinutes: 30 },
    ],
  },
])("refuses invalid fields %j", (patch) => {
  expect(create.safeParse({ ...valid, ...patch }).success).toBe(false);
});
