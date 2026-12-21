import { expect } from "vitest";
import * as primary from "../../apps/web/app/api/v2/alcalen/active-user-fair-billing-meter/route";
import * as alias from "../../apps/web/app/api/v2/alcalen/fair-billing-meter/route";
import { runDurabilityChecks } from "./feature-durability";

runDurabilityChecks(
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
  },
  {
    "locks quantities through finalization and dispute": async ({ create, patch }) => {
      const original = await create();
      await patch(original, { activeHostSeats: 11 }, 409);
      const settled = await patch(original, { status: "FINALIZED", activeHostSeats: 3 });
      const data = JSON.parse(settled.payloadJson);
      expect(data.netBillableCents).toBe(4500);
      expect(data.billingAttestationSignature).not.toEqual(
        JSON.parse(original.payloadJson).billingAttestationSignature
      );
      await patch(settled, { status: "ACTIVE" }, 409);
      await patch(settled, { status: "DISPUTED", activeHostSeats: 0 }, 409);
      const dispute = await patch(settled, { status: "DISPUTED" });
      expect(dispute.payloadJson).toEqual(settled.payloadJson);
      await patch(dispute, { status: "CREDITED", activeHostSeats: 0 }, 409);
    },
  }
);
