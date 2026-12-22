import { prisma } from "@calcom/prisma";
import { expect } from "vitest";
import { computeAuditChecksum } from "../../apps/api/v2/src/modules/alcalen/alcalen-resilience";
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
      await patch(paused, { status: "ACTIVE", syncCursor: "skipped" }, 409);
      const resumed = await patch(paused, { status: "ACTIVE" });
      await patch(resumed, { syncCursor: "next-after-resume" });
    },
    "re-authorization required prevents a cursor advance": async ({ create, patch }) => {
      const saved = await create({ providerStatus: 401 });
      await patch(saved, { syncCursor: "skip" }, 409);
    },

    "atomically purges sensitive data on direct deletion, retaining only a verifiable tombstone": async ({
      create,
      tenantId,
      send,
    }) => {
      const row = await create();
      const remove = () =>
        send(
          ["managed-calendar-sync-engine-caldav-ews", alias],
          "DELETE",
          undefined,
          "?id=" + row.id + "&expectedVersion=" + row.version
        );
      const pair = await Promise.all([remove(), remove()]);
      expect(pair.filter((r) => r.status === 200)).toHaveLength(1);
      expect(pair.filter((r) => [409, 404].includes(r.status))).toHaveLength(1);
      const where = { tenantId, id: row.id };
      const result = await prisma.alcalenCalendarSyncConnectionF46.findFirstOrThrow({ where });
      expect(result.deletedAt).toBeInstanceOf(Date);
      expect(result.status).toBe("DELETED");
      expect(JSON.parse(result.payloadJson)).toEqual({ purged: true });
      const { version, status, payloadJson, idempotencyKey } = result;
      expect(result.auditChecksum).toBe(
        computeAuditChecksum({ featureId: "R18-F46", tenantId, idempotencyKey, status, version, payloadJson })
      );
      expect(await prisma.alcalenUsageLedger.count({ where: { tenantId } })).toBe(2);
    },
  }
);
