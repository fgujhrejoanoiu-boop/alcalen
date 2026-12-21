import { expect } from "vitest";
import * as primary from "../../apps/web/app/api/v2/alcalen/dynamic-seating-paid-group-classes/route";
import * as alias from "../../apps/web/app/api/v2/alcalen/group-seating/route";
import { runDurabilityChecks } from "./feature-durability";

runDurabilityChecks(
  "R18-F72",
  ["dynamic-seating-paid-group-classes", primary],
  ["group-seating", alias],
  {
    classTitle: "Enterprise Architecture Live Workshop",
    instructorUserId: "inst-72",
    sessionStartIso: "2027-05-10T16:00:00.000Z",
    maxSeats: 25,
    reservedSeats: 20,
    seatPriceCents: 4900,
    currency: "USD",
    waitlistEnabled: true,
  },
  {
    invalid: [
      [{ reservedSeats: 26 }, 400],
      [{ seatPriceCents: 100000000 }, 400],
    ],
  },
  {
    "keeps availability synchronized and charges only successful transitions": async ({ create, patch }) => {
      const saved = await create({ reservedSeats: 25 });
      expect(saved.status).toBe("SOLD_OUT");
      await patch(saved, { reservedSeats: 26 }, 409);
      await patch(saved, { reservedSeats: 22, status: "SOLD_OUT" }, 409);
      const open = await patch(saved, { reservedSeats: 24 });
      expect(open.status).toBe("ACTIVE");
      expect(JSON.parse(open.payloadJson)).toMatchObject({
        soldOut: false,
        remainingSeats: 1,
        projectedGrossCents: 117600,
      });
      const full = await patch(open, { reservedSeats: 25 });
      expect(full.status).toBe("SOLD_OUT");
      const completed = await patch(full, { status: "COMPLETED" });
      await patch(completed, { reservedSeats: 0, status: "ACTIVE" }, 409);
    },
    "prevents a cancelled class from accepting a new reservation": async ({ create, patch }) => {
      const cancelled = await patch(await create(), { status: "CANCELLED" });
      await patch(cancelled, { reservedSeats: 21 }, 409);
    },
  }
);
