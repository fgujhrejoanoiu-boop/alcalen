import { expect } from "vitest";
import * as primary from "../../apps/web/app/api/v2/alcalen/resource-booking/route";
import * as alias from "../../apps/web/app/api/v2/alcalen/resource-room-equipment-booking/route";
import { runDurabilityChecks } from "./feature-durability";

runDurabilityChecks(
  "R18-F47",
  ["resource-booking", primary],
  ["resource-room-equipment-booking", alias],
  {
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
  },
  {
    invalid: [
      [{ r22RebacChecked: true }, 400],
      [{ rooms: [] }, 400],
      [{ rooms: [{ roomId: "r", capacity: 1, equipmentTags: [], availableSlotIds: ["s", "s"] }] }, 400],
    ],
  },
  {
    "prevents reactivation after RELEASED": async ({ create, patch }) => {
      const row = await create();
      await patch(row, { r22RebacChecked: true }, 400);
      const closed = await patch(row, { status: "RELEASED" });
      expect(closed.status).toBe("RELEASED");
      expect(JSON.parse(closed.payloadJson)).toMatchObject({
        selectedRoomId: null,
        selectedSlotId: null,
        precomputedConflictFreeSlots: [],
        graphDigest: null,
      });
      await patch(closed, { status: "ACTIVE" }, 409);
    },
  }
);
