import { expect, it } from "vitest";
import { resourceBookingCreateSchema as create } from "./resource_room_booking_prisma_repository";

const valid = {
  locationId: "clinic_north_01",
  rebacLocationPolicyId: "r22_loc_north_staff",
  attendeeCount: 3,
  requiredEquipment: ["chair", "lamp"],
  staffAvailableSlotIds: ["slot_1400", "slot_1500"],
  rooms: [
    {
      roomId: "studio_b",
      capacity: 4,
      equipmentTags: ["chair", "lamp", "mirror"],
      availableSlotIds: ["slot_1500"],
    },
  ],
};
it("accepts a well-formed request before checking boundary cases", () => {
  expect(create.safeParse(valid).success).toBe(true);
});
it.each([
  { r22RebacChecked: true },
  { rooms: [] },
  { rooms: [{ roomId: "r", capacity: 1, equipmentTags: [], availableSlotIds: ["s", "s"] }] },
])("refuses invalid fields %j", (patch) => {
  expect(create.safeParse({ ...valid, ...patch }).success).toBe(false);
});
