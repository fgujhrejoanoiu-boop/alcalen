import { expect } from "vitest";
import { issueAlcalenBearerToken } from "../../apps/api/v2/src/modules/alcalen/alcalen-auth";
import * as primary from "../../apps/web/app/api/v2/alcalen/smart-waitlist-backfill/route";
import * as alias from "../../apps/web/app/api/v2/alcalen/smart-waitlist-cancellation-backfill/route";
import { runDurabilityChecks } from "./feature-durability";

runDurabilityChecks(
  "R18-F54",
  ["smart-waitlist-backfill", primary],
  ["smart-waitlist-cancellation-backfill", alias],
  {
    cancelledSlotId: "slot_2026_12_19_0900",
    claimLatencySec: 14,
    waitlistEntries: [
      { contactId: "cnt_alpha", priorityScore: 88, smsOptInConsent: true, emailOptInConsent: true },
      { contactId: "cnt_beta", priorityScore: 92, smsOptInConsent: false, emailOptInConsent: true },
      { contactId: "cnt_gamma", priorityScore: 76, smsOptInConsent: true, emailOptInConsent: false },
    ],
  },
  undefined,
  {
    "allows only one of two competing plans to claim the same slot": async ({
      create,
      read,
      send,
      tenantId,
      secret,
    }) => {
      const first = await create();
      const authorization =
        "Bearer " + issueAlcalenBearerToken({ sub: "test-operator", tenantId, roles: ["admin"] }, secret);
      const response = await alias.POST(
        new Request("https://calendar.example.invalid/api/v2/alcalen/smart-waitlist-cancellation-backfill", {
          method: "POST",
          headers: { authorization, "idempotency-key": "second-plan", "content-type": "application/json" },
          body: JSON.stringify({
            cancelledSlotId: "slot_2026_12_19_0900",
            waitlistEntries: [{ contactId: "cnt_beta", priorityScore: 90, smsOptInConsent: true }],
          }),
        })
      );
      expect(response.status).toBe(201);
      const second = (await response.json()).data;
      const claim = (id: string, claimedByContactId: string) => ({
        id,
        expectedVersion: 1,
        status: "CLAIMED",
        claimedByContactId,
      });
      const results = await Promise.all([
        send(["smart-waitlist-backfill", primary], "PATCH", claim(first.id, "cnt_alpha")),
        send(["smart-waitlist-cancellation-backfill", alias], "PATCH", claim(second.id, "cnt_beta")),
      ]);
      expect(results.map((result) => result.status).sort()).toEqual([200, 409]);
      const saved = await Promise.all([read(first.id), read(second.id)]);
      expect(saved.map((row) => row.status).sort()).toEqual(["ACTIVE", "CLAIMED"]);
      expect(saved.map((row) => row.version).sort()).toEqual([1, 2]);
    },
  }
);
