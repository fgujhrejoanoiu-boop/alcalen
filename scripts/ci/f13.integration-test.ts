import { expect } from "vitest";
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
