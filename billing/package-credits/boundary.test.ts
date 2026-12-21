import { expect, it } from "vitest";
import { recurringPackageCreditCreateSchema as create } from "./recurring_package_credit_prisma_repository";

const valid = {
  packageId: "pkg_coaching_12",
  clientId: "cli_acme_01",
  totalCredits: 12,
  redeemedCredits: 2,
  requestedSessions: 4,
  rrule: "FREQ=WEEKLY;BYDAY=MO,WE;COUNT=4",
  ianaTimezone: "America/Los_Angeles",
  expiresAtIso: "2027-12-31T23:59:59Z",
  r20InvoiceRef: "r20_inv_9001",
  r26ContactId: "r26_contact_42",
};
it("accepts a well-formed request before checking boundary cases", () => {
  expect(create.safeParse(valid).success).toBe(true);
});
it.each([
  { rrule: "FREQ=DAILY;COUNT=3" },
  { redeemedCredits: 13 },
  { ianaTimezone: "Unknown/Central" },
])("refuses invalid fields %j", (patch) => {
  expect(create.safeParse({ ...valid, ...patch }).success).toBe(false);
});
