import { expect } from "vitest";
import * as alias from "../../apps/web/app/api/v2/alcalen/live-instant-call-queue/route";
import * as primary from "../../apps/web/app/api/v2/alcalen/live-instant-call-queue-talk-now/route";
import { runDurabilityChecks } from "./feature-durability";

runDurabilityChecks(
  "R18-F59",
  ["live-instant-call-queue-talk-now", primary],
  ["live-instant-call-queue", alias],
  {
    leadId: "lead_acme_501",
    r38QualificationScore: 91,
    onlineReps: [
      { repId: "rep_01", presenceState: "ONLINE", activeCalls: 1 },
      { repId: "rep_02", presenceState: "ONLINE", activeCalls: 0 },
    ],
    callConsentBannerAccepted: true,
    connectLatencySec: 9.2,
    pickupRatePct: 78,
    r26LeadRef: "r26_lead_acme_501",
    r05PresenceChannel: "r05:presence:enterprise-ae",
  },
  {
    invalid: [
      [
        {
          onlineReps: [
            { repId: "r", presenceState: "ONLINE", activeCalls: 0 },
            { repId: "r", presenceState: "OFFLINE", activeCalls: 0 },
          ],
        },
        400,
      ],
      [{ callConsentBannerAccepted: "yes" }, 400],
    ],
  },
  {
    "withdrawal releases the representative and removes all join evidence": async ({ create, patch }) => {
      const row = await patch(await create(), { callConsentBannerAccepted: false });
      expect(row.status).toBe("CANCELLED");
      expect(JSON.parse(row.payloadJson)).toMatchObject({
        assignedRepId: null,
        onlineReps: [],
        r27RoomId: null,
        r27InstantJoinAttestation: null,
        queueDigest: null,
        callConsentBannerVerified: false,
      });
      await patch(row, { status: "CONNECTED" }, 409);
    },
    "requires consent before contact": async ({ create, patch }) => {
      const row = await create({ callConsentBannerAccepted: false });
      expect(JSON.parse(row.payloadJson).r27InstantJoinAttestation).toBeNull();
      await patch(row, { status: "RINGING" }, 409);
      await patch(row, { callConsentBannerAccepted: true }, 400);
    },
    "refreshes performance thresholds and permanently ends a completed call": async ({ create, patch }) => {
      const row = await create();
      await patch(row, { status: "COMPLETED" }, 409);
      const connected = await patch(row, { status: "CONNECTED", connectLatencySec: 20, pickupRatePct: 64 });
      expect(JSON.parse(connected.payloadJson)).toMatchObject({ connectSlaMet: false, pickupKpiMet: false });
      const done = await patch(connected, { status: "COMPLETED" });
      expect(JSON.parse(done.payloadJson).r27RoomId).toBeNull();
      await patch(done, { status: "RINGING" }, 409);
    },
  }
);
