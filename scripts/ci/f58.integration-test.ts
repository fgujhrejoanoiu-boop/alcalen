import { expect } from "vitest";
import * as primary from "../../apps/web/app/api/v2/alcalen/focus-time-clustering/route";
import * as alias from "../../apps/web/app/api/v2/alcalen/focus-time-defense-meeting-clustering/route";
import { runDurabilityChecks } from "./feature-durability";

runDurabilityChecks(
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
  },
  {
    "reissues the scoring policy and removes archived availability": async ({ create, patch }) => {
      const row = await create();
      const next = await patch(row, { strictMode: false });
      expect(JSON.parse(next.payloadJson).policyAttestation).not.toBe(
        JSON.parse(row.payloadJson).policyAttestation
      );
      const closed = await patch(next, { status: "ARCHIVED" });
      expect(JSON.parse(closed.payloadJson)).toMatchObject({
        protectedFocusBlocks: [],
        candidateSlots: [],
        scoredSlots: [],
        policyAttestation: null,
      });
      await patch(closed, { status: "ACTIVE" }, 409);
    },
  }
);
