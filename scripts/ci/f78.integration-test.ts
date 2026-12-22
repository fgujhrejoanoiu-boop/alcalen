import { expect } from "vitest";
import * as primary from "../../apps/web/app/api/v2/alcalen/calendly-chilipiper-migrator/route";
import * as alias from "../../apps/web/app/api/v2/alcalen/one-click-calendly-chilipiper-migrator/route";
import { runDurabilityChecks } from "./feature-durability";

runDurabilityChecks(
  "R18-F78",
  ["calendly-chilipiper-migrator", primary],
  ["one-click-calendly-chilipiper-migrator", alias],
  {
    sourceProvider: "calendly",
    eventTypesImported: 12,
    routingRulesImported: 8,
    teamsImported: 3,
    ruleFidelityPct: 98.5,
    estimatedMinutes: 7.5,
    legacyBookingUrls: [
      "https://calendly.com/acme/intro-call",
      "https://calendly.com/acme/intro-call",
      "https://calendly.com/acme/enterprise-demo",
    ],
    oauthTokenRaw: "oauth_live_secret_token_987654321",
  },
  {
    invalid: [
      [{ legacyBookingUrls: ["https://calendly.com.example.invalid/a"] }, 400],
      [{ legacyBookingUrls: ["https://calendly.com/abc?token=secret"] }, 400],
      [{ legacyBookingUrls: ["https://calendly.com/a-b", "https://calendly.com/a/b"] }, 400],
    ],
  },
  {
    "binds estimates to a new manifest while keeping the OAuth token purged": async ({ create, patch }) => {
      const row = await create();
      for (const status of ["VERIFIED", "COMPLETED", "ROLLED_BACK"]) await patch(row, { status }, 400);
      const pass = await patch(row, { ruleFidelityPct: 95, estimatedMinutes: 10 });
      const proof = JSON.parse(pass.payloadJson);
      expect(proof.slaCompliant).toBe(true);
      expect(proof.manifestSignature).not.toBe(JSON.parse(row.payloadJson).manifestSignature);
      expect(proof.oauthTokenRaw).toBeUndefined();
      expect(proof.oauthTokenHash).toBe(JSON.parse(row.payloadJson).oauthTokenHash);
      const slow = await patch(pass, { estimatedMinutes: 10.01 });
      expect(JSON.parse(slow.payloadJson).slaCompliant).toBe(false);
      const drift = await patch(slow, { ruleFidelityPct: 94.99, estimatedMinutes: 9 });
      expect(JSON.parse(drift.payloadJson).slaCompliant).toBe(false);
    },
  }
);
