import * as primary from "../../apps/web/app/api/v2/alcalen/dynamic-seating-paid-group-classes/route";
import * as alias from "../../apps/web/app/api/v2/alcalen/group-seating/route";
import { verifyFeatureRoutes } from "./feature-route-contract";

verifyFeatureRoutes(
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
  }
);
