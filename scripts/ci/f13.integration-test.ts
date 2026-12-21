import * as primary from "../../apps/web/app/api/v2/alcalen/cloudevents-bridge/route";
import * as alias from "../../apps/web/app/api/v2/alcalen/r03-cloudevents-durable-workflow-bridge/route";
import { verifyFeatureRoutes } from "./feature-route-contract";

verifyFeatureRoutes(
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
  }
);
