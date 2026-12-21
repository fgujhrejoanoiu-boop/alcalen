import { expect, it } from "vitest";
import { dynamicSeatingClassCreateSchema as create } from "./dynamic_seating_paid_group_classes_prisma_repository";

const valid = {
  classTitle: "Enterprise Architecture Live Workshop",
  instructorUserId: "inst-72",
  sessionStartIso: "2027-05-10T16:00:00.000Z",
  maxSeats: 25,
  reservedSeats: 20,
  seatPriceCents: 4900,
  currency: "USD",
  waitlistEnabled: true,
};
it("accepts a well-formed request before checking boundary cases", () => {
  expect(create.safeParse(valid).success).toBe(true);
});
it.each([{ reservedSeats: 26 }, { seatPriceCents: 100000000 }])("refuses invalid fields %j", (patch) => {
  expect(create.safeParse({ ...valid, ...patch }).success).toBe(false);
});
