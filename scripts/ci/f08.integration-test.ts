import { prisma } from "@calcom/prisma";
import { expect } from "vitest";
import { computeAuditChecksum } from "../../apps/api/v2/src/modules/alcalen/alcalen-resilience";
import * as primary from "../../apps/web/app/api/v2/alcalen/two-way-google-outlook-caldav-mesh/route";
import * as alias from "../../apps/web/app/api/v2/alcalen/two-way-mesh/route";
import { runDurabilityChecks } from "./feature-durability";

runDurabilityChecks(
  "R18-F08",
  ["two-way-google-outlook-caldav-mesh", primary],
  ["two-way-mesh", alias],
  {
    calendarProvider: "GOOGLE",
    externalCalendarId: "primary@workspace.example",
    syncCursor: "cursor-v1-abc",
    conflictStrategy: "LATEST_ETAG",
    syncNodes: ["google-in", "etag-merge", "caldav-out"],
    syncEdges: [
      { from: "google-in", to: "etag-merge" },
      { from: "etag-merge", to: "caldav-out" },
    ],
  },
  { invalid: [[{ syncCursor: "  " }, 400]], excluded: ["cursor-v1-abc"] },
  {
    "keeps unacknowledged deltas pending without returning the provider cursor": async ({
      create,
      patch,
    }) => {
      const row = await create();
      await patch(row, { status: "SYNCED" }, 400);
      await patch(row, { status: "CONFLICT", syncCursor: "blocked" }, 409);
      const paused = await patch(row, { status: "PAUSED" });
      await patch(paused, { syncCursor: "blocked" }, 409);
      await patch(paused, { status: "ACTIVE", syncCursor: "blocked" }, 409);
      const active = await patch(paused, { status: "ACTIVE" });
      const next = await patch(active, { syncCursor: "opaque-replacement" });
      expect(next.payloadJson).not.toContain("opaque-replacement");
      const value = JSON.parse(next.payloadJson);
      expect(value.conflictResolutionOutcome).toBe("AWAITING_PROVIDER");
      expect(value.etagDigest).not.toBe(JSON.parse(row.payloadJson).etagDigest);
    },

    "atomically purges sensitive data on direct deletion, retaining only a verifiable tombstone": async ({
      create,
      tenantId,
      send,
    }) => {
      const row = await create();
      const remove = () =>
        send(
          ["two-way-mesh", alias],
          "DELETE",
          undefined,
          "?id=" + row.id + "&expectedVersion=" + row.version
        );
      const pair = await Promise.all([remove(), remove()]);
      expect(pair.filter((r) => r.status === 200)).toHaveLength(1);
      expect(pair.filter((r) => [409, 404].includes(r.status))).toHaveLength(1);
      const where = { tenantId, id: row.id };
      const result = await prisma.alcalenCoreF08State.findFirstOrThrow({ where });
      expect(result.deletedAt).toBeInstanceOf(Date);
      expect(result.status).toBe("DELETED");
      expect(JSON.parse(result.payloadJson)).toEqual({ purged: true });
      const { version, status, payloadJson, idempotencyKey } = result;
      expect(result.auditChecksum).toBe(
        computeAuditChecksum({ featureId: "R18-F08", tenantId, idempotencyKey, status, version, payloadJson })
      );
      expect(await prisma.alcalenUsageLedger.count({ where: { tenantId } })).toBe(2);
    },
  }
);
