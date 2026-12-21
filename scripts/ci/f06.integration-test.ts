import { expect } from "vitest";
import * as primary from "../../apps/web/app/api/v2/alcalen/ai-natural-language-rescheduler/route";
import * as alias from "../../apps/web/app/api/v2/alcalen/ai-rescheduler/route";
import { runDurabilityChecks } from "./feature-durability";

runDurabilityChecks(
  "R18-F06",
  ["ai-natural-language-rescheduler", primary],
  ["ai-rescheduler", alias],
  {
    bookingUid: "bk_98765",
    naturalLanguagePrompt: "Move my Tuesday demo to Wednesday afternoon after 2pm",
    timezone: "America/New_York",
    candidateSlots: [
      { slotIso: "2027-02-10T19:00:00.000Z", lexicalRank: 3, semanticRank: 4 },
      { slotIso: "2027-02-10T20:00:00.000Z", lexicalRank: 1, semanticRank: 1 },
      { slotIso: "2027-02-10T21:00:00.000Z", lexicalRank: 2, semanticRank: 2 },
    ],
    queryNodes: ["parse", "retrieve", "rank"],
    queryEdges: [
      { from: "parse", to: "retrieve" },
      { from: "retrieve", to: "rank" },
    ],
  },
  { invalid: [[{ timezone: "fake-tz" }, 400]], excluded: ["Move my Tuesday demo"] },
  {
    "cannot reschedule or revive a rejected proposal": async ({ create, patch }) => {
      const saved = await create();
      await patch(saved, { status: "RESCHEDULED" }, 400);
      const rejected = await patch(saved, { status: "REJECTED" });
      expect(JSON.parse(rejected.payloadJson)).toMatchObject({
        approvalState: "REJECTED",
        bestSlotIso: null,
        rankedSlots: [],
        candidateCount: 0,
      });
      await patch(rejected, { status: "ACTIVE" }, 409);
    },
  }
);
