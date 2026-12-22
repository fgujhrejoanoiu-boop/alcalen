import { expect, it } from "vitest";
import { workflowTriggerBridgeCreateSchema as create } from "./r03_bidirectional_workflow_triggers_prisma_repository";

const valid = {
  workflowId: "wf-r03-booking-sync",
  direction: "bidirectional",
  triggerEvent: "booking.created",
  r03EndpointUrl: "https://r03.meridian.test/hooks/alcalen",
  retryMaxAttempts: 5,
  webhookSigningKey: "whsec_live_super_secret_key_998877",
  dispatchLatencyMs: 120,
};
it("accepts a well-formed request before checking boundary cases", () => {
  expect(create.safeParse(valid).success).toBe(true);
});
it.each([
  { r03EndpointUrl: "https://r03.example/path?key=exposed" },
  { r03EndpointUrl: "https://r03.example/path#token" },
  { webhookSigningKey: "                " },
])("refuses invalid fields %j", (patch) => {
  expect(create.safeParse({ ...valid, ...patch }).success).toBe(false);
});
