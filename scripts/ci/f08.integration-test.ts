import { expect } from "vitest";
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
      const next = await patch(row, { syncCursor: "opaque-replacement" });
      expect(next.payloadJson).not.toContain("opaque-replacement");
      const value = JSON.parse(next.payloadJson);
      expect(value.conflictResolutionOutcome).toBe("AWAITING_PROVIDER");
      expect(value.etagDigest).not.toBe(JSON.parse(row.payloadJson).etagDigest);
    },
  }
);
