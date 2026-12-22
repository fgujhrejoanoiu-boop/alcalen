import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { expect, vi } from "vitest";
import { issueAlcalenBearerToken } from "../../apps/api/v2/src/modules/alcalen/alcalen-auth";
import * as primary from "../../apps/web/app/api/v2/alcalen/email-edge-negotiator/route";
import * as alias from "../../apps/web/app/api/v2/alcalen/r25-email-edge-negotiator-ai-concierge/route";
import { runDurabilityChecks } from "./feature-durability";

runDurabilityChecks(
  "R18-F51",
  ["email-edge-negotiator", primary],
  ["r25-email-edge-negotiator-ai-concierge", alias],
  {
    threadId: "thr_acme_101",
    senderEmail: "prospect@acme.example",
    locale: "de-DE",
    dkimVerified: true,
    spfVerified: true,
    detectedTimezone: "Europe/Berlin",
    proposedSlots: ["2026-12-21T10:00:00Z", "2026-12-21T14:00:00Z"],
    responseLatencyMs: 3900,
  },
  {
    invalid: [
      [{ detectedTimezone: "Invalid/Here" }, 400],
      [{ proposedSlots: ["tomorrow"] }, 400],
      [{ proposedSlots: ["2028-01-01T01:00:00Z", "2028-01-01T01:00:00.000Z"] }, 400],
    ],
  },
  {
    "quarantines unsigned mail even with positive authentication flags": async ({ create, patch }) => {
      const row = await create();
      expect(JSON.parse(row.payloadJson)).toMatchObject({
        senderAuthenticated: false,
        selectedSlot: null,
        replyAttestation: null,
        replyAction: "QUARANTINE_UNVERIFIED_SENDER",
      });
      await patch(row, { status: "BOOKED" }, 400);
      const closed = await patch(row, { status: "QUARANTINED" });
      await patch(closed, { status: "ACTIVE" }, 409);
    },
    "binds the provider statement to the tenant, message, time and receipt": async ({ tenantId, secret }) => {
      const key = randomBytes(32).toString("hex");
      vi.stubEnv("ALCALEN_R25_INGRESS_KEYS", JSON.stringify([{ tenantId, secret: key }]));
      const authorization =
        "Bearer " + issueAlcalenBearerToken({ sub: "test-operator", tenantId, roles: ["admin"] }, secret);
      const idempotencyKey = randomUUID();
      const input = {
        idempotencyKey,
        threadId: "thread-349",
        senderEmail: "buyer@example.org",
        locale: "en-US",
        dkimVerified: true,
        spfVerified: true,
        detectedTimezone: "Europe/London",
        timezoneAmbiguous: false,
        proposedSlots: ["2038-01-01T10:00:00Z"],
        responseLatencyMs: 400,
        r38ModelProfile: "r38-negotiator-v2",
      };
      const now = Math.floor(Date.now() / 1000);
      const sign = (time: number, tenant = tenantId) => {
        const body = JSON.stringify([
          "r25.negotiation.v1",
          tenant,
          time,
          idempotencyKey,
          input.threadId,
          input.senderEmail,
          input.locale,
          true,
          true,
          input.detectedTimezone,
          false,
          input.proposedSlots,
          400,
          null,
          input.r38ModelProfile,
          [],
          [],
        ]);
        return { issuedAt: time, signature: createHmac("sha256", key).update(body).digest("hex") };
      };
      const post = (extra: Record<string, unknown>) =>
        alias.POST(
          new Request(
            "https://calendar.example.invalid/api/v2/alcalen/r25-email-edge-negotiator-ai-concierge",
            {
              method: "POST",
              headers: { authorization, "content-type": "application/json" },
              body: JSON.stringify({ ...input, ingress: sign(now), ...extra }),
            }
          )
        );
      for (const change of [
        { ingress: sign(now - 301) },
        { ingress: sign(now + 600) },
        { ingress: sign(now, "foreign") },
        { idempotencyKey: randomUUID() },
        { senderEmail: "substitution@example.org" },
        { proposedSlots: ["2038-01-01T11:00:00Z"] },
      ])
        expect((await post(change)).status).toBe(403);
      const created = await post({});
      expect(created.status).toBe(201);
      const saved = (await created.json()).data;
      const value = JSON.parse(saved.payloadJson);
      expect(value.senderAuthenticated).toBe(true);
      expect(value.replyAttestation).toMatch(/^[a-f0-9]{64}$/);
      expect(saved.payloadJson).not.toContain(key);
      const replay = await post({});
      expect(replay.status).toBe(200);
      expect((await replay.json()).data.id).toBe(saved.id);
      vi.stubEnv("ALCALEN_R25_INGRESS_KEYS", "[]");
      expect((await post({})).status).toBe(403);
    },
  }
);
