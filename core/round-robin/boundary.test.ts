import { expect, it } from "vitest";
import { weightedRoundRobinCreateSchema as create } from "./weighted_round_robin_prisma_repository";

const valid = {
  queueName: "na-enterprise-inbound",
  isolationLevel: "serializable",
  doubleBookingCount: 0,
  reps: [
    { repId: "ae-1", weight: 2, activeLoad: 6, maxCapacity: 10, rampFactor: 1 },
    { repId: "ae-2", weight: 1.5, activeLoad: 2, maxCapacity: 10, rampFactor: 1 },
  ],
};
it("accepts a well-formed request before checking boundary cases", () => {
  expect(create.safeParse(valid).success).toBe(true);
});
it.each([
  {
    reps: [
      { repId: "a", weight: 1, activeLoad: 1, maxCapacity: 2 },
      { repId: " a", weight: 1, activeLoad: 0, maxCapacity: 2 },
    ],
  },
  { reps: [] },
])("refuses invalid fields %j", (patch) => {
  expect(create.safeParse({ ...valid, ...patch }).success).toBe(false);
});
