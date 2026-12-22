import { expect, it } from "vitest";
import {
  aiReschedulerCreateSchema,
  aiReschedulerUpdateSchema,
  needsClarification,
} from "./ai_rescheduler_prisma_repository";

const slots = ["2027-11-07T05:30:00Z", "2027-11-07T06:30:00Z"].map((slotIso) => ({
  slotIso,
  lexicalRank: 1,
  semanticRank: 1,
}));
it("distinguishes the fall-back fold from distinct wall clocks", () => {
  expect(needsClarification(slots, "America/New_York")).toBe(true);
  expect(needsClarification(slots, "UTC")).toBe(false);
});
it("refuses repeated instants with different precision", () => {
  const candidateSlots = [slots[0], { ...slots[0], slotIso: "2027-11-07T05:30:00.000Z" }];
  expect(
    aiReschedulerCreateSchema.safeParse({
      timezone: "UTC",
      candidateSlots,
      bookingUid: "b-1",
      naturalLanguagePrompt: "move it",
    }).success
  ).toBe(false);
});
it("does not accept a client claim of completed reschedule", () => {
  expect(
    aiReschedulerUpdateSchema.safeParse({ id: "a", expectedVersion: 1, status: "RESCHEDULED" }).success
  ).toBe(false);
});
