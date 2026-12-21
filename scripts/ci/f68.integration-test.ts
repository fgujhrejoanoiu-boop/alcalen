import { expect } from "vitest";
import * as primary from "../../apps/web/app/api/v2/alcalen/booking-conversion-no-show-bi-r07/route";
import * as alias from "../../apps/web/app/api/v2/alcalen/conversion-noshow-bi/route";
import { runDurabilityChecks } from "./feature-durability";

runDurabilityChecks(
  "R18-F68",
  ["booking-conversion-no-show-bi-r07", primary],
  ["conversion-noshow-bi", alias],
  {
    funnelId: "funnel-enterprise-demo",
    windowPeriod: "30d",
    pageViews: 1000,
    slotSelections: 320,
    confirmedBookings: 200,
    completedMeetings: 170,
    noShowCount: 30,
    r07DatasetRef: "r07_booking_funnel_v1",
    queryLatencyMs: 110,
  },
  {
    invalid: [
      [{ completedMeetings: 171 }, 400],
      [{ pageViews: 0 }, 400],
      [{ confirmedBookings: 321 }, 400],
    ],
  },
  {
    "reissues the attestation and prevents archived snapshots from being republished": async ({
      create,
      patch,
    }) => {
      const row = await create();
      const fast = await patch(row, { queryLatencyMs: 500 });
      const before = JSON.parse(fast.payloadJson);
      expect(before.slaCompliant).toBe(true);
      const slow = await patch(fast, { queryLatencyMs: 501, status: "ARCHIVED" });
      const after = JSON.parse(slow.payloadJson);
      expect(after.slaCompliant).toBe(false);
      expect(after.snapshotDigest).not.toBe(before.snapshotDigest);
      expect(after.r07AttestationSignature).not.toBe(before.r07AttestationSignature);
      await patch(slow, { status: "PUBLISHED" }, 409);
      await patch(slow, { queryLatencyMs: 1 }, 409);
    },
  }
);
