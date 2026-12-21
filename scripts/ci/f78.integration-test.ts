import * as primary from "../../apps/web/app/api/v2/alcalen/calendly-chilipiper-migrator/route";
import * as alias from "../../apps/web/app/api/v2/alcalen/one-click-calendly-chilipiper-migrator/route";
import { verifyFeatureRoutes } from "./feature-route-contract";

verifyFeatureRoutes(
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
  }
);
