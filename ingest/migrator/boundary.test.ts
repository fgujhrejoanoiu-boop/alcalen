import { expect, it } from "vitest";
import { migratorCreateSchema as create } from "./calendly_chilipiper_migrator_prisma_repository";

const valid = {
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
};
it("accepts a well-formed request before checking boundary cases", () => {
  expect(create.safeParse(valid).success).toBe(true);
});
it.each([
  { legacyBookingUrls: ["https://calendly.com.example.invalid/a"] },
  { legacyBookingUrls: ["https://calendly.com/abc?token=secret"] },
  { legacyBookingUrls: ["https://calendly.com/a-b", "https://calendly.com/a/b"] },
])("refuses invalid fields %j", (patch) => {
  expect(create.safeParse({ ...valid, ...patch }).success).toBe(false);
});
