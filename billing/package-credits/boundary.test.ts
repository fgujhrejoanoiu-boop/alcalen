import { expect, it } from "vitest";
import {
  recurringPackageCreditCreateSchema as create,
  expandSessions,
} from "./recurring_package_credit_prisma_repository";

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

it.each([
  "FREQ=WEEKLY;INTERVAL=0;COUNT=4",
  "FREQ=WEEKLY;BYDAY=MO,MO;COUNT=4",
  "FREQ=DAILY;COUNT=4;BYSECOND=1",
  "FREQ=WEEKLY;UNTIL=20270101",
])("bounds anchored rules %s", (rrule) => {
  expect(create.safeParse({ ...valid, rrule, firstSessionIso: "2027-03-08T17:00:00Z" }).success).toBe(false);
});
it.each([
  "2027-03-07T10:30:00Z",
  "2027-10-31T08:30:00Z",
])("refuses a missing or ambiguous following wall time starting %s", (firstSessionIso) => {
  expect(() =>
    expandSessions(create.parse({ ...valid, firstSessionIso, rrule: "FREQ=WEEKLY;COUNT=4" }))
  ).toThrow("unambiguous");
});
it("rejects a first session outside BYDAY or a last session at expiry", () => {
  const base = { ...valid, firstSessionIso: "2027-03-08T17:00:00Z" };
  expect(() => expandSessions(create.parse({ ...base, rrule: "FREQ=WEEKLY;BYDAY=TU;COUNT=4" }))).toThrow();
  expect(() => expandSessions(create.parse({ ...base, expiresAtIso: "2027-03-17T16:00:00Z" }))).toThrow();
});
