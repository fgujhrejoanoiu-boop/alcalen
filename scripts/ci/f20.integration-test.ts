import * as primary from "../../apps/web/app/api/v2/alcalen/billing-metering/route";
import * as alias from "../../apps/web/app/api/v2/alcalen/stripe-usage-metering-self-serve-billing/route";
import { runDurabilityChecks } from "./feature-durability";

runDurabilityChecks(
  "R18-F20",
  ["billing-metering", primary],
  ["stripe-usage-metering-self-serve-billing", alias],
  {
    planTier: "PRO",
    billingWindow: "2026-12",
    meterName: "bookings_confirmed",
    includedUnits: 1000,
    consumedUnits: 1250,
    overageUnitPriceCents: 4,
  },
  {
    invalid: [
      [{ consumedUnits: -1 }, 400],
      [{ consumedUnits: Number.MAX_SAFE_INTEGER }, 400],
      [{ overageUnitPriceCents: 1e15 }, 400],
      [{ meterName: "x" }, 400],
    ],
  },
  {
    "clients cannot overwrite measured consumption or invoice a preview": async ({ create, patch }) => {
      const saved = await create();
      await patch(saved, { consumedUnits: 0 }, 400);
      await patch(saved, { status: "INVOICED" }, 400);
    },
  }
);
