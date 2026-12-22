import { expect } from "vitest";
import * as primary from "../../apps/web/app/api/v2/alcalen/multi-channel-sms-whatsapp-reminders/route";
import * as alias from "../../apps/web/app/api/v2/alcalen/sms-whatsapp-reminders/route";
import { runDurabilityChecks } from "./feature-durability";

runDurabilityChecks(
  "R18-F65",
  ["multi-channel-sms-whatsapp-reminders", primary],
  ["sms-whatsapp-reminders", alias],
  {
    bookingId: "bk_sms_001",
    channel: "dual_failover",
    recipientPhoneE164: "+447700900123",
    templateLocale: "en-GB",
    offsetMinutesBefore: 120,
    optInConsentVerified: true,
    quietHoursRespect: true,
    deliveryLatencyMs: 280,
  },
  {
    invalid: [
      [{ recipientPhoneE164: "447700900123" }, 400],
      [{ recipientPhoneE164: "+0123456789" }, 400],
      [{ recipientPhoneE164: "+4411111111111111111" }, 400],
    ],
  },
  {
    "opt-out erases destination references and rejects a fabricated carrier receipt": async ({
      create,
      patch,
    }) => {
      const row = await create();
      expect(JSON.parse(row.payloadJson).dispatchAllowed).toBe(false);
      await patch(row, { status: "DELIVERED" }, 400);
      await patch(row, { optInConsentVerified: true }, 400);
      const denied = await patch(row, { optInConsentVerified: false });
      expect(JSON.parse(denied.payloadJson)).toMatchObject({
        dispatchAllowed: false,
        recipientPhoneMasked: null,
        recipientPhoneHash: null,
        webhookSignature: null,
      });
      await patch(denied, { status: "ACTIVE" }, 409);
    },
  }
);
