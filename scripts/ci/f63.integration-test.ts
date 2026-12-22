import { expect } from "vitest";
import * as primary from "../../apps/web/app/api/v2/alcalen/booking-shield/route";
import * as alias from "../../apps/web/app/api/v2/alcalen/spam-fake-email-bot-booking-shield/route";
import { runDurabilityChecks } from "./feature-durability";

runDurabilityChecks(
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
  },
  {
    "a risk decision cannot grant booking access or be edited into approval": async ({ create, patch }) => {
      const row = await create();
      await patch(row, { status: "ALLOWLISTED" }, 400);
      await patch(row, { turnstileScore: 1 }, 400);
      const denied = await patch(row, { status: "BLOCKED" });
      expect(JSON.parse(denied.payloadJson)).toMatchObject({
        verdict: "BLOCK",
        bookingAuthorized: false,
        shieldProofDigest: null,
      });
      await patch(denied, { status: "ACTIVE" }, 409);
    },
  }
);
