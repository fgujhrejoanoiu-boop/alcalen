import { expect } from "vitest";
import * as primary from "../../apps/web/app/api/v2/alcalen/calendar-sync-engine/route";
import * as alias from "../../apps/web/app/api/v2/alcalen/managed-calendar-sync-engine-caldav-ews/route";
import { runDurabilityChecks } from "./feature-durability";

runDurabilityChecks(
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
  },
  {
    "recomputes the cursor and backoff without replacing OAuth credentials": async ({ create, patch }) => {
      const row = await create();
      const saved = JSON.parse(row.payloadJson);
      await patch(row, { oauthAccessToken: "replace-token" }, 400);
      const throttled = await patch(row, { providerRateLimitHits: 2, webhookDeltaLatencyMs: 3000 });
      expect(throttled.status).toBe("BACKOFF_THROTTLED");
      expect(JSON.parse(throttled.payloadJson)).toMatchObject({
        adaptiveBackoffMs: 1000,
        adaptiveBackoffActive: true,
        slaWithin3sDelta: false,
      });
      await patch(throttled, { syncCursor: "next" }, 409);
      const fresh = await patch(throttled, { providerRateLimitHits: 0, syncCursor: "next" });
      const updated = JSON.parse(fresh.payloadJson);
      expect(fresh.status).toBe("ACTIVE");
      expect(updated.syncDigest).not.toBe(saved.syncDigest);
      expect(updated.encryptedOAuth).toEqual(saved.encryptedOAuth);
      const paused = await patch(fresh, { status: "PAUSED" });
      await patch(paused, { syncCursor: "lost" }, 409);
    },
    "re-authorization required prevents a cursor advance": async ({ create, patch }) => {
      const saved = await create({ providerStatus: 401 });
      await patch(saved, { syncCursor: "skip" }, 409);
    },
  }
);
