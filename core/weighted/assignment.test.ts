import { expect, it } from "vitest";
import { selectEligibleHost } from "./assignment";

const a = { hostId: "a", weight: 5, slaResponseMs: 110 };
const b = { ...a, hostId: "b" };
it("breaks equal scores by last assignment, then host ID", () => {
  expect(selectEligibleHost([b, a], 180, 0).selectedHostId).toBe("a");
  expect(selectEligibleHost([{ ...a, lastAssignedAt: 10 }, b], 180, 12).selectedHostId).toBe("b");
});
it("expires cooldown at equality, without bypassing a ramped cap", () => {
  expect(selectEligibleHost([{ ...a, cooldownUntilMs: 10 }], 180, 10).selectedHostId).toBe("a");
  expect(
    selectEligibleHost(
      [
        { ...a, cooldownUntilMs: 11 },
        { ...b, activeLoad: 5, maxCapacity: 10, rampFactor: 0.5 },
      ],
      180,
      10
    ).selectedHostId
  ).toBeNull();
});
it("assigns an unloaded host before a similarly weighted busy host", () => {
  expect(selectEligibleHost([{ ...a, activeLoad: 3, weight: 10 }, b], 180, 0).selectedHostId).toBe("b");
});
