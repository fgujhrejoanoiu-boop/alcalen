import { expect } from "vitest";
import * as primary from "../../apps/web/app/api/v2/alcalen/embeddable-sdk/route";
import * as alias from "../../apps/web/app/api/v2/alcalen/embeddable-white-label-booking-sdk/route";
import { runDurabilityChecks } from "./feature-durability";

runDurabilityChecks(
  "R18-F07",
  ["embeddable-sdk", primary],
  ["embeddable-white-label-booking-sdk", alias],
  {
    brandSlug: "meridian-health",
    allowedOrigins: ["https://book.meridian.example", "https://portal.meridian.example"],
    webhookUrl: "https://hooks.meridian.example/alcalen/sdk",
    retryMaxAttempts: 5,
  },
  {
    invalid: [
      [{ allowedOrigins: ["http://bad.invalid"] }, 400],
      [{ allowedOrigins: ["https://app.example/path"] }, 400],
      [{ allowedOrigins: ["https://127.0.0.1"] }, 400],
      [{ allowedOrigins: ["https://a.example", "https://a.example"] }, 400],
    ],
  },
  {
    "revocation clears embed identity, origins and webhook retries": async ({ create, patch }) => {
      const row = await create();
      const closed = await patch(row, { status: "REVOKED" });
      expect(JSON.parse(closed.payloadJson)).toMatchObject({
        allowedOrigins: [],
        webhookUrl: null,
        embedTokenHash: null,
        retryMaxAttempts: 0,
        backoffScheduleMs: [],
      });
      await patch(closed, { status: "ACTIVE" }, 409);
    },
  }
);
