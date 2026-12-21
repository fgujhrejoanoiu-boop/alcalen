import * as primary from "../../apps/web/app/api/v2/alcalen/booking-shield/route";
import * as alias from "../../apps/web/app/api/v2/alcalen/spam-fake-email-bot-booking-shield/route";
import { verifyFeatureRoutes } from "./feature-route-contract";

verifyFeatureRoutes(
  "R18-F63",
  ["booking-shield", primary],
  ["spam-fake-email-bot-booking-shield", alias],
  {
    bookingAttemptId: "att_live_001",
    inviteeEmail: "bot@throwaway.example",
    clientIpHash: "sha256ip_11223344",
    disposableDomainDetected: true,
    mxRecordValid: false,
    turnstileScore: 0.15,
    velocityPerMinute: 12,
    honeypotTriggered: false,
  },
  {
    invalid: [
      [{ clientIpHash: "raw ip address" }, 400],
      [{ inviteeEmail: "missing-domain" }, 400],
      [{ turnstileScore: 1.01 }, 400],
    ],
  }
);
