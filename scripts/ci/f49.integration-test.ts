import * as primary from "../../apps/web/app/api/v2/alcalen/invoice-ninja-handoff/route";
import * as alias from "../../apps/web/app/api/v2/alcalen/r20-invoice-ninja-handoff-bridge/route";
import { verifyFeatureRoutes } from "./feature-route-contract";

verifyFeatureRoutes(
  "R18-F49",
  ["invoice-ninja-handoff", primary],
  ["r20-invoice-ninja-handoff-bridge", alias],
  {
    bookingId: "bkg-49-001",
    r20AccountId: "r20-acct-eu-42",
    r26CrmContactId: "r26-contact-88",
    taxVatId: "GB123456789",
    currency: "GBP",
    r20Reachable: true,
    lineItems: [
      { description: "Strategy Consultation", unitPriceCents: 15000, quantity: 1 },
      { description: "Follow-up Workshop", unitPriceCents: 10000, quantity: 2 },
    ],
  },
  {
    invalid: [
      [{ syncedReceiptsCount: 2, totalReceiptsCount: 1 }, 400],
      [{ syncedReceiptsCount: 1 }, 400],
      [{ lineItems: [{ description: " ", quantity: 1, unitPriceCents: 100 }] }, 400],
    ],
  }
);
