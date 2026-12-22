import { expect } from "vitest";
import * as primary from "../../apps/web/app/api/v2/alcalen/invoice-ninja-handoff/route";
import * as alias from "../../apps/web/app/api/v2/alcalen/r20-invoice-ninja-handoff-bridge/route";
import { runDurabilityChecks } from "./feature-durability";

runDurabilityChecks(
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
  },
  {
    "prevents reactivation after CANCELLED": async ({ create, patch }) => {
      const row = await create();
      expect(JSON.parse(row.payloadJson)).toMatchObject({
        deliveryState: "AWAITING_R20",
        syncedReceiptsRatePct: 0,
        kpiCompliant: false,
        zeroBillingOverlapVerified: false,
      });
      for (const status of ["DRAFT_SYNCED", "QUEUED_OUTBOX_72H", "RECONCILED"])
        await patch(row, { status }, 400);
      await patch(row, { r20Reachable: true }, 400);
      const closed = await patch(row, { status: "CANCELLED" });
      expect(closed.status).toBe("CANCELLED");
      expect(JSON.parse(closed.payloadJson)).toMatchObject({
        deliveryState: "CANCELLED",
        webhookHandoffSignature: null,
        outboxRetryTtlHours: 0,
      });
      await patch(closed, { status: "ACTIVE" }, 409);
    },
  }
);
