import { expect, it } from "vitest";
import { invoiceNinjaHandoffCreateSchema as create } from "./invoice_ninja_handoff_prisma_repository";

const valid = {
  bookingId: "bkg-49-001",
  r20AccountId: "r20-acct-eu-42",
  r26CrmContactId: "r26-contact-88",
  taxVatId: "GB123456789",
  currency: "GBP",
  r20Reachable: true,
  lineItems: [
    { description: "Strategy Consultation", unitPriceCents: 15000, quantity: 1 },
    { description: "Follow-up Workshop", unitPriceCents: 10000, quantity: 2 },
  ],
};
it("accepts a well-formed request before checking boundary cases", () => {
  expect(create.safeParse(valid).success).toBe(true);
});
it.each([
  { syncedReceiptsCount: 2, totalReceiptsCount: 1 },
  { syncedReceiptsCount: 1 },
  { lineItems: [{ description: " ", quantity: 1, unitPriceCents: 100 }] },
])("refuses invalid fields %j", (patch) => {
  expect(create.safeParse({ ...valid, ...patch }).success).toBe(false);
});
