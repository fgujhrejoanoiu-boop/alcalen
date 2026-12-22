import { expect } from "vitest";
import * as primary from "../../apps/web/app/api/v2/alcalen/r03-bi-directional-workflow-triggers/route";
import * as alias from "../../apps/web/app/api/v2/alcalen/workflow-triggers/route";
import { runDurabilityChecks } from "./feature-durability";

runDurabilityChecks(
  "R18-F67",
  ["r03-bi-directional-workflow-triggers", primary],
  ["workflow-triggers", alias],
  {
    workflowId: "wf-r03-booking-sync",
    direction: "bidirectional",
    triggerEvent: "booking.created",
    r03EndpointUrl: "https://r03.meridian.test/hooks/alcalen",
    retryMaxAttempts: 5,
    webhookSigningKey: "whsec_live_super_secret_key_998877",
    dispatchLatencyMs: 120,
  },
  {
    invalid: [
      [{ r03EndpointUrl: "https://r03.example/path?key=exposed" }, 400],
      [{ r03EndpointUrl: "https://r03.example/path#token" }, 400],
      [{ webhookSigningKey: "                " }, 400],
    ],
  },
  {
    "rebinds changed retry budgets and invalidates paused proof": async ({ create, patch }) => {
      const row = await create();
      await patch(row, { retryMaxAttempts: 13 }, 400);
      const next = await patch(row, { retryMaxAttempts: 12 });
      const proof = JSON.parse(next.payloadJson);
      expect(proof.r03EnvelopeSignature).not.toBe(JSON.parse(row.payloadJson).r03EnvelopeSignature);
      const paused = await patch(next, { status: "PAUSED" });
      expect(JSON.parse(paused.payloadJson).r03EnvelopeSignature).toBeNull();
      const online = await patch(paused, { status: "ACTIVE" });
      expect(JSON.parse(online.payloadJson).r03EnvelopeSignature).toBe(proof.r03EnvelopeSignature);
      const opened = await patch(online, { status: "CIRCUIT_OPEN" });
      await patch(opened, { status: "ACTIVE" }, 409);
    },
  }
);
