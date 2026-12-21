import * as primary from "../../apps/web/app/api/v2/alcalen/focus-time-clustering/route";
import * as alias from "../../apps/web/app/api/v2/alcalen/focus-time-defense-meeting-clustering/route";
import { verifyFeatureRoutes } from "./feature-route-contract";

verifyFeatureRoutes(
  "R18-F58",
  ["focus-time-clustering", primary],
  ["focus-time-defense-meeting-clustering", alias],
  {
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
  },
  {
    invalid: [
      [{ protectedFocusBlocks: [{ dayOfWeek: 1, startHour: 12, endHour: 12 }] }, 400],
      [
        {
          protectedFocusBlocks: [
            { dayOfWeek: 1, startHour: 10, endHour: 12 },
            { dayOfWeek: 1, startHour: 11, endHour: 13 },
          ],
        },
        400,
      ],
    ],
  }
);
