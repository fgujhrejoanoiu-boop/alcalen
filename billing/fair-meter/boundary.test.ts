import { expect, it } from "vitest";
import { activeUserFairBillingCreateSchema as create } from "./active_user_fair_billing_meter_prisma_repository";

const valid = {
  billingPeriod: "2027-04",
  provisionedSeats: 10,
  activeHostSeats: 6,
  inactiveAutoCreditEnabled: true,
  unitPriceCents: 1500,
  currency: "USD",
  prorationDaysRatio: 1,
};
it("accepts a well-formed request before checking boundary cases", () => {
  expect(create.safeParse(valid).success).toBe(true);
});
it.each([
  { billingPeriod: "2027-13" },
  { activeHostSeats: 11 },
  { unitPriceCents: 1e16 },
])("refuses invalid fields %j", (patch) => {
  expect(create.safeParse({ ...valid, ...patch }).success).toBe(false);
});
