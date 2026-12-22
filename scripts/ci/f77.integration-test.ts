import { expect } from "vitest";
import * as primary from "../../apps/web/app/api/v2/alcalen/post-meeting-outcome-capture/route";
import * as alias from "../../apps/web/app/api/v2/alcalen/post-meeting-r10-r04-outcome-capture/route";
import { runDurabilityChecks } from "./feature-durability";

runDurabilityChecks(
  "R18-F77",
  ["post-meeting-outcome-capture", primary],
  ["post-meeting-r10-r04-outcome-capture", alias],
  {
    bookingId: "bkg-77001",
    r10RecapId: "r10-recap-01",
    r26DealId: "r26-deal-42",
    r04TranscriptAvailable: true,
    recordingConsentVerified: true,
    autoDispositionTag: "QUALIFIED",
    autoLoggedRatePct: 92,
    crmWebhookUrl: "https://crm.example.com/webhooks/outcomes",
  },
  {
    invalid: [
      [{ crmWebhookUrl: "https://crm.example.com/hook?token=personal" }, 400],
      [{ crmWebhookUrl: "https://user@crm.example.com/hook" }, 400],
    ],
  },
  {
    "prevents reactivation after REVOKED": async ({ create, patch }) => {
      const row = await create();
      for (const status of ["VERIFIED", "LOGGED", "FALLBACK_SENT"]) await patch(row, { status }, 400);
      await patch(row, { autoLoggedRatePct: 100 }, 400);
      const closed = await patch(row, { status: "REVOKED" });
      expect(closed.status).toBe("REVOKED");
      expect(JSON.parse(closed.payloadJson)).toMatchObject({
        bookingId: null,
        r10RecapId: null,
        r26DealId: null,
        crmWebhookUrl: null,
        recordingConsentVerified: false,
        webhookSignature: null,
      });
      await patch(closed, { status: "ACTIVE" }, 409);
    },
  }
);
