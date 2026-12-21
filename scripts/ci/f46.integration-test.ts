import * as primary from "../../apps/web/app/api/v2/alcalen/calendar-sync-engine/route";
import * as alias from "../../apps/web/app/api/v2/alcalen/managed-calendar-sync-engine-caldav-ews/route";
import { verifyFeatureRoutes } from "./feature-route-contract";

verifyFeatureRoutes(
  "R18-F46",
  ["calendar-sync-engine", primary],
  ["managed-calendar-sync-engine-caldav-ews", alias],
  {
    provider: "caldav",
    accountEmail: "ops@acme.example",
    oauthAccessToken: "ews_secret_refresh_token_987654321",
    workerPoolShard: "pool-eu-02",
    webhookDeltaLatencyMs: 910,
    providerRateLimitHits: 0,
  },
  {
    invalid: [
      [{ retryAfterSec: 86401 }, 400],
      [{ providerStatus: 600 }, 400],
    ],
    excluded: ["ews_secret_refresh_token_987654321"],
  }
);
