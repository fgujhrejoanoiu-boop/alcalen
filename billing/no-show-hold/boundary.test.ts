import { expect, it } from "vitest";
import { noShowCardHoldCreateSchema as create } from "./no_show_card_hold_prisma_repository";

const valid = {
  setupIntentId: "seti_1Q9abcXYZ12345",
  paymentMethodToken: "pm_1Q9tokSAQA67890",
  holdAmountCents: 7500,
  currency: "USD",
  noShowRiskScore: 0.78,
  captureSuccessRatePct: 99.6,
  authExpiresAtIso: "2026-12-28T00:55:42.093Z",
  autoCaptureEnabled: true,
  bookingId: "bkg_99123",
  r20LedgerRef: "r20_ledger_0042",
};
it("accepts a well-formed request before checking boundary cases", () => {
  expect(create.safeParse(valid).success).toBe(true);
});
it.each([
  { paymentMethodToken: "raw-card" },
  { cardNumber: "unacceptable" },
  { cvv: "forbidden" },
])("refuses invalid fields %j", (patch) => {
  expect(create.safeParse({ ...valid, ...patch }).success).toBe(false);
});
