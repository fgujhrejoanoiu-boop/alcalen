import { expect } from "vitest";
import * as alias from "../../apps/web/app/api/v2/alcalen/payment-gated/route";
import * as primary from "../../apps/web/app/api/v2/alcalen/payment-gated-consultations-no-show/route";
import { runDurabilityChecks } from "./feature-durability";

runDurabilityChecks(
  "R18-F04",
  ["payment-gated-consultations-no-show", primary],
  ["payment-gated", alias],
  {
    bookingUid: "bk_consult_9001",
    amountCents: 25000,
    currency: "INR",
    noShowFeePercent: 35,
    stripePaymentIntentId: "pi_3ConsultHold9001",
  },
  {
    invalid: [
      [{ amountCents: 99 }, 400],
      [{ noShowFeePercent: 101 }, 400],
    ],
  },
  {
    "does not let a quote masquerade as a payment": async ({ create, patch }) => {
      const quote = await create();
      expect(JSON.parse(quote.payloadJson).mode).toBe("preview");
      for (const status of ["CAPTURED", "RELEASED", "NO_SHOW_CHARGED"]) await patch(quote, { status }, 400);
    },
  }
);
