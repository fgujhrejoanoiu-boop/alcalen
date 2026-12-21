import { expect, it } from "vitest";
import {
  computeFunnelBiMetrics,
  conversionNoShowBiCreateSchema as schema,
} from "./booking_conversion_noshow_bi_r07_prisma_repository";

const empty = {
  funnelId: "f1",
  windowPeriod: "30d",
  pageViews: 0,
  slotSelections: 0,
  confirmedBookings: 0,
  completedMeetings: 0,
  noShowCount: 0,
};
it("keeps all empty funnel rates finite", () => {
  expect(computeFunnelBiMetrics("t", schema.parse(empty), "s")).toMatchObject({
    conversionRatePct: 0,
    noShowRatePct: 0,
    completionRatePct: 0,
  });
});
it.each([
  "slotSelections",
  "confirmedBookings",
  "noShowCount",
  "completedMeetings",
])("rejects impossible totals for %s", (field) => {
  expect(schema.safeParse({ ...empty, [field]: 1 }).success).toBe(false);
});
