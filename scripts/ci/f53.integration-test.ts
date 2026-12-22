import { prisma } from "@calcom/prisma";
import { expect } from "vitest";
import { computeAuditChecksum } from "../../apps/api/v2/src/modules/alcalen/alcalen-resilience";
import * as alias from "../../apps/web/app/api/v2/alcalen/dynamic-calendar-overlay/route";
import * as primary from "../../apps/web/app/api/v2/alcalen/dynamic-calendar-overlay-savvycal-ux/route";
import { runDurabilityChecks } from "./feature-durability";

runDurabilityChecks(
  "R18-F53",
  ["dynamic-calendar-overlay-savvycal-ux", primary],
  ["dynamic-calendar-overlay", alias],
  {
    provider: "google",
    hostCalendarId: "cal_host_primary",
    zeroStorageReadOnly: true,
    overlayLoadLatencyMs: 185,
    oauthFrictionDetected: true,
    hostCandidateSlots: [
      { startIso: "2026-12-21T14:00:00Z", endIso: "2026-12-21T14:30:00Z", rank: 1 },
      { startIso: "2026-12-21T15:00:00Z", endIso: "2026-12-21T15:30:00Z", rank: 2 },
    ],
    transientInviteeBusySlots: [
      {
        startIso: "2026-12-21T14:00:00Z",
        endIso: "2026-12-21T14:15:00Z",
        title: "CONFIDENTIAL_INVITEE_BOARD_SYNC",
      },
    ],
  },
  {
    invalid: [
      [{ hostCandidateSlots: [{ startIso: "2027-05-01T00:00:00Z", endIso: "2027-05-01T00:00:00Z" }] }, 400],
      [
        { transientInviteeBusySlots: [{ startIso: "2027-05-02T00:00:00Z", endIso: "2027-05-01T00:00:00Z" }] },
        400,
      ],
    ],
  },
  {
    "switches provider when OAuth recovers and clears results after expiry": async ({ create, patch }) => {
      const row = await create();
      const next = await patch(row, { oauthFrictionDetected: false, overlayLoadLatencyMs: 300 });
      expect(JSON.parse(next.payloadJson)).toMatchObject({
        anonIcsFallbackActive: false,
        effectiveProvider: "google",
        slaWithin300msOverlay: false,
        overlaySessionDigest: null,
      });
      await patch(next, { status: "ANON_ICS_FALLBACK" }, 409);
      const expired = await patch(next, { status: "EXPIRED" });
      expect(JSON.parse(expired.payloadJson)).toMatchObject({
        rankedCandidateSlots: [],
        hostCalendarId: null,
        icsFeedDigest: null,
      });
      await patch(expired, { status: "ACTIVE" }, 409);
    },

    "atomically purges sensitive data on direct deletion, retaining only a verifiable tombstone": async ({
      create,
      tenantId,
      send,
    }) => {
      const row = await create();
      const remove = () =>
        send(
          ["dynamic-calendar-overlay", alias],
          "DELETE",
          undefined,
          "?id=" + row.id + "&expectedVersion=" + row.version
        );
      const pair = await Promise.all([remove(), remove()]);
      expect(pair.filter((r) => r.status === 200)).toHaveLength(1);
      expect(pair.filter((r) => [409, 404].includes(r.status))).toHaveLength(1);
      const where = { tenantId, id: row.id };
      const result = await prisma.alcalenDynamicCalendarOverlayF53.findFirstOrThrow({ where });
      expect(result.deletedAt).toBeInstanceOf(Date);
      expect(result.status).toBe("DELETED");
      expect(JSON.parse(result.payloadJson)).toEqual({ purged: true });
      const { version, status, payloadJson, idempotencyKey } = result;
      expect(result.auditChecksum).toBe(
        computeAuditChecksum({ featureId: "R18-F53", tenantId, idempotencyKey, status, version, payloadJson })
      );
      expect(await prisma.alcalenUsageLedger.count({ where: { tenantId } })).toBe(2);
    },
  }
);
