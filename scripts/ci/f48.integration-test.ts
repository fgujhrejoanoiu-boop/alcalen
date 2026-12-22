import { expect } from "vitest";
import * as alias from "../../apps/web/app/api/v2/alcalen/no-show-card-hold/route";
import * as primary from "../../apps/web/app/api/v2/alcalen/no-show-card-hold-auto-fee-engine/route";
import { runDurabilityChecks } from "./feature-durability";

runDurabilityChecks(
  "R18-F48",
  ["no-show-card-hold-auto-fee-engine", primary],
  ["no-show-card-hold", alias],
  {
    setupIntentId: "seti_1Q9abcXYZ12345",
    paymentMethodToken: "pm_1Q9tokSAQA67890",
    holdAmountCents: 7500,
    currency: "USD",
    noShowRiskScore: 0.78,
    captureSuccessRatePct: 99.6,
    authExpiresAtIso: "2026-12-28T00:55:42.093Z",
    autoCaptureEnabled: true,
    bookingId: "bkg_99123",
    r20LedgerRef: "r20_ledger_0042",
  },
  {
    invalid: [
      [{ paymentMethodToken: "raw-card" }, 400],
      [{ cardNumber: "unacceptable" }, 400],
      [{ cvv: "forbidden" }, 400],
    ],
  },
  {
    "prevents reactivation after CANCELLED": async ({ create, patch }) => {
      const row = await create();
      expect(JSON.parse(row.payloadJson)).toMatchObject({
        authorizationVerified: false,
        autoCaptureRecommended: false,
      });
      for (const status of ["AUTHORIZED", "CAPTURED", "RELEASED"]) await patch(row, { status }, 400);
      await patch(row, { r20LedgerRef: "forged" }, 400);
      await patch(row, { authExpiresAtIso: "2099-01-01T00:00:00Z" }, 400);
      const closed = await patch(row, { status: "CANCELLED" });
      expect(closed.status).toBe("CANCELLED");
      expect(JSON.parse(closed.payloadJson)).toMatchObject({
        paymentMethodTokenFingerprint: null,
        holdAction: "CANCELLED",
        captureAttestation: null,
      });
      await patch(closed, { status: "REAUTH_PENDING" }, 409);
    },
  }
);
