import * as primary from "../../apps/web/app/api/v2/alcalen/active-user-fair-billing-meter/route";
import * as alias from "../../apps/web/app/api/v2/alcalen/fair-billing-meter/route";
import { verifyFeatureRoutes } from "./feature-route-contract";

verifyFeatureRoutes(
  "R18-F74",
  ["active-user-fair-billing-meter", primary],
  ["fair-billing-meter", alias],
  {
    billingPeriod: "2027-04",
    provisionedSeats: 10,
    activeHostSeats: 6,
    inactiveAutoCreditEnabled: true,
    unitPriceCents: 1500,
    currency: "USD",
    prorationDaysRatio: 1,
  },
  {
    invalid: [
      [{ billingPeriod: "2027-13" }, 400],
      [{ activeHostSeats: 11 }, 400],
      [{ unitPriceCents: 1e16 }, 400],
    ],
  }
);
