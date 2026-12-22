import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { prisma } from "@calcom/prisma";
import { expect, vi } from "vitest";
import { POST as acknowledge } from "../../apps/web/app/api/v2/alcalen/cloudevents-bridge/acknowledgements/route";
import * as primary from "../../apps/web/app/api/v2/alcalen/cloudevents-bridge/route";
import * as alias from "../../apps/web/app/api/v2/alcalen/r03-cloudevents-durable-workflow-bridge/route";
import { runDurabilityChecks } from "./feature-durability";

runDurabilityChecks(
  "R18-F13",
  ["cloudevents-bridge", primary],
  ["r03-cloudevents-durable-workflow-bridge", alias],
  {
    workflowId: "wf-n8n-001",
    targetBridge: "n8n",
    source: "/alcalen/workflows/n8n",
    eventData: { trigger: "booking.confirmed", bookingId: "bk-101" },
    attempt: 1,
    maxAttempts: 4,
    baseDelayMs: 500,
    maxDelayMs: 10000,
    workflowNodes: ["ingest", "enrich", "dispatch"],
    workflowEdges: [
      { from: "ingest", to: "enrich" },
      { from: "enrich", to: "dispatch" },
    ],
  },
  {
    invalid: [
      [{ outboxState: "DISPATCHED" }, 400],
      [{ attempt: 5, maxAttempts: 4 }, 400],
      [{ baseDelayMs: 20000 }, 400],
    ],
  },
  {
    "accepts one authenticated event receipt, rejects substitution and deduplicates concurrent deliveries":
      async ({ tenantId, create, read, patch }) => {
        const row = await create();
        const { cloudEvent } = JSON.parse(row.payloadJson);
        const key = randomBytes(32).toString("hex");
        const grant = { tenantId, bridge: "n8n", key };
        const value = {
          id: row.id,
          tenantId,
          bridge: grant.bridge,
          eventId: cloudEvent.id,
          eventSignature: cloudEvent.signature,
          deliveryId: randomUUID(),
          expectedVersion: 1,
          attempt: 1,
        };
        const submit = (changes: Record<string, unknown> = {}, age = 0, secret = key, raw?: string) => {
          const body = raw ?? JSON.stringify({ ...value, ...changes });
          const time = String(Math.floor(Date.now() / 1000) - age);
          const sig = createHmac("sha256", secret)
            .update("r03-ack-v1." + time + "." + body)
            .digest("hex");
          return acknowledge(
            new Request(
              "https://calendar.example.invalid/api/v2/alcalen/cloudevents-bridge/acknowledgements",
              {
                method: "POST",
                headers: {
                  "content-type": "application/json",
                  "x-alcalen-timestamp": time,
                  "x-alcalen-signature": sig,
                },
                body,
              }
            )
          );
        };
        vi.stubEnv("ALCALEN_R03_ACK_KEYS", JSON.stringify([grant, { ...grant, tenantId: "another" }]));
        expect((await submit()).status).toBe(503);
        vi.stubEnv("ALCALEN_R03_ACK_KEYS", JSON.stringify([grant]));
        expect((await submit({}, 0, key, "x".repeat(4097))).status).toBe(413);
        expect((await submit({}, 0, key, "{")).status).toBe(400);
        expect((await submit({}, 301)).status).toBe(401);
        expect((await submit({}, -301)).status).toBe(401);
        expect((await submit({}, 0, "wrong-key")).status).toBe(401);
        expect((await submit({ tenantId: "other" })).status).toBe(401);
        expect((await submit({ bridge: "webhook" })).status).toBe(401);
        expect((await submit({ eventId: "different" })).status).toBe(409);
        expect((await submit({ eventSignature: "f".repeat(64) })).status).toBe(409);
        expect((await submit({ attempt: 2 })).status).toBe(409);
        expect((await submit({ id: randomUUID() })).status).toBe(404);
        expect(await read(row.id)).toEqual(row);
        const responses = await Promise.all([submit(), submit()]);
        expect(responses.map((r) => r.status)).toEqual([200, 200]);
        const results = await Promise.all(responses.map((r) => r.json()));
        expect(results.map((x) => x.deduplicated).sort()).toEqual([false, true]);
        const sent = await read(row.id);
        expect(sent).toMatchObject({ version: 2, status: "DISPATCHED" });
        expect(JSON.parse(sent.payloadJson)).toMatchObject({
          deliveryId: value.deliveryId,
          pollingBatch: { state: "DISPATCHED", nextRetryDelayMs: 0 },
        });
        await patch(sent, { attempt: 2 }, 409);
        expect((await submit({ expectedVersion: 2 })).status).toBe(409);
        expect((await submit({ deliveryId: randomUUID() })).status).toBe(409);
        expect(await prisma.alcalenCreateReceipt.count({ where: { tenantId } })).toBe(2);
        expect(await prisma.alcalenUsageLedger.count({ where: { tenantId } })).toBe(1);
      },
    "rejects skipped retries and freezes the polling state on exhaustion": async ({ create, patch }) => {
      const saved = await create();
      await patch(saved, { attempt: 3 }, 409);
      await patch(saved, { status: "DISPATCHED" }, 400);
      await patch(saved, { status: "ENQUEUED", outboxState: "DEAD_LETTER" }, 409);
      const two = await patch(saved, { attempt: 2 });
      const data = JSON.parse(two.payloadJson);
      expect(data.pollingBatch.nextRetryDelayMs).toBe(data.retrySchedule[1].delayMs);
      await patch(two, { attempt: 1 }, 409);
      const three = await patch(two, { attempt: 3 });
      const dead = await patch(three, { attempt: 4, deadLetterReason: "Delivery timed out" });
      expect(dead.status).toBe("DEAD_LETTER");
      expect(JSON.parse(dead.payloadJson).pollingBatch).toMatchObject({
        state: "DEAD_LETTER",
        attempt: 4,
        nextRetryDelayMs: 0,
      });
      await patch(dead, { status: "ENQUEUED" }, 409);
    },
  }
);
