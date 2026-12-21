import * as alias from "../../apps/web/app/api/v2/alcalen/no-show-card-hold/route";
import * as primary from "../../apps/web/app/api/v2/alcalen/no-show-card-hold-auto-fee-engine/route";
import { verifyFeatureRoutes } from "./feature-route-contract";

verifyFeatureRoutes(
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
  }
);
