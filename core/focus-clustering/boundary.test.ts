import { expect, it } from "vitest";
import { focusTimeClusteringCreateSchema as create } from "./focus_time_clustering_prisma_repository";

const valid = {
  ownerUserId: "usr_deep_work_01",
  protectedFocusBlocks: [
    { dayOfWeek: 1, startHour: 9, endHour: 12 },
    { dayOfWeek: 3, startHour: 9, endHour: 12 },
    { dayOfWeek: 5, startHour: 9, endHour: 12 },
  ],
  candidateSlots: [
    { slotId: "s1", adjacentToExistingMeeting: true, overlapsFocusBlock: false },
    { slotId: "s2", adjacentToExistingMeeting: true, overlapsFocusBlock: false },
    { slotId: "s3", adjacentToExistingMeeting: true, overlapsFocusBlock: false },
    { slotId: "s4", adjacentToExistingMeeting: false, overlapsFocusBlock: false },
  ],
  strictMode: true,
  r38ProtectorEnabled: true,
  r07FocusMetricKey: "r07_focus_defense_weekly_hours",
};
it("accepts a well-formed request before checking boundary cases", () => {
  expect(create.safeParse(valid).success).toBe(true);
});
it.each([
  { protectedFocusBlocks: [{ dayOfWeek: 1, startHour: 12, endHour: 12 }] },
  {
    protectedFocusBlocks: [
      { dayOfWeek: 1, startHour: 10, endHour: 12 },
      { dayOfWeek: 1, startHour: 11, endHour: 13 },
    ],
  },
])("refuses invalid fields %j", (patch) => {
  expect(create.safeParse({ ...valid, ...patch }).success).toBe(false);
});
