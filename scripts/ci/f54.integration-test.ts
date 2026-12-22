import { randomUUID } from "node:crypto";
import { prisma } from "@calcom/prisma";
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
    "rejects expired offers before checking the claim lock": async ({ create, patch }) => {
      const expired = await create({ offerExpiresAt: new Date(0).toISOString() });
      await patch(expired, { status: "CLAIMED", claimedByContactId: "cnt_alpha" }, 409);
    },
    "requires a future cancelled booking owned by this team at the instant of claim": async ({ secret }) => {
      const admin = await prisma.user.create({
        data: { email: randomUUID() + "@example.invalid" },
        select: { id: true },
      });
      const team = await prisma.team.create({ data: { name: randomUUID() }, select: { id: true } });
      const other = await prisma.team.create({ data: { name: randomUUID() }, select: { id: true } });
      await prisma.membership.create({
        data: { teamId: team.id, userId: admin.id, accepted: true, role: "ADMIN" },
      });
      const event = await prisma.eventType.create({
        data: { teamId: other.id, title: "Slot", slug: randomUUID(), length: 30 },
        select: { id: true },
      });
      const uid = randomUUID();
      await prisma.booking.create({
        data: {
          uid,
          title: "Released",
          eventTypeId: event.id,
          startTime: new Date(Date.now() + 3600000),
          endTime: new Date(Date.now() + 5400000),
          status: "CANCELLED",
        },
      });
      const authorization =
        "Bearer " +
        issueAlcalenBearerToken(
          { sub: "user-" + admin.id, tenantId: "team-" + team.id, roles: ["admin"] },
          secret
        );
      const send = (method: "POST" | "PATCH", body: unknown) =>
        (method === "POST" ? alias.POST : alias.PATCH)(
          new Request(
            "https://calendar.example.invalid/api/v2/alcalen/smart-waitlist-cancellation-backfill",
            {
              method,
              headers: { authorization, "content-type": "application/json", "idempotency-key": uid },
              body: JSON.stringify(body),
            }
          )
        );
      const created = await send("POST", {
        cancelledSlotId: uid,
        waitlistEntries: [{ contactId: "customer", priorityScore: 1, smsOptInConsent: true }],
      });
      expect(created.status).toBe(201);
      const id = (await created.json()).data.id;
      const claim = () =>
        send("PATCH", { id, expectedVersion: 1, status: "CLAIMED", claimedByContactId: "customer" });
      expect((await claim()).status).toBe(409);
      await prisma.booking.update({ where: { uid }, data: { status: "ACCEPTED" } });
      await prisma.eventType.update({ where: { id: event.id }, data: { teamId: team.id } });
      expect((await claim()).status).toBe(409);
      await prisma.booking.update({ where: { uid }, data: { status: "CANCELLED", startTime: new Date(0) } });
      expect((await claim()).status).toBe(409);
      await prisma.booking.update({ where: { uid }, data: { startTime: new Date(Date.now() + 3600000) } });
      expect((await claim()).status).toBe(200);
    },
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
      const winner = results[0].status === 200 ? 0 : 1;
      expect(
        (
          await send(
            ["smart-waitlist-backfill", primary],
            "DELETE",
            undefined,
            "?id=" + saved[winner].id + "&expectedVersion=2"
          )
        ).status
      ).toBe(200);
      const next = claim(saved[1 - winner].id, winner === 0 ? "cnt_beta" : "cnt_alpha");
      expect((await send(["smart-waitlist-backfill", primary], "PATCH", next)).status).toBe(409);
    },
  }
);
