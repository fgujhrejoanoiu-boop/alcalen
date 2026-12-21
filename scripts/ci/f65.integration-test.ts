import * as primary from "../../apps/web/app/api/v2/alcalen/multi-channel-sms-whatsapp-reminders/route";
import * as alias from "../../apps/web/app/api/v2/alcalen/sms-whatsapp-reminders/route";
import { verifyFeatureRoutes } from "./feature-route-contract";

verifyFeatureRoutes(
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
  }
);
