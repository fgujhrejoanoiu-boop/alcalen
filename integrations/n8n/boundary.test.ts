import { expect, it } from "vitest";
import { buildOutboxCloudEvent, r03CloudEventsUpdateSchema } from "./r03_cloudevents_prisma_repository";

it("separates simultaneous events and signs the body", () => {
  const input = {
    tenantId: "t",
    workflowId: "w",
    data: { id: 1 },
    type: "created",
    source: "/bookings",
    timeIso: "2026-12-19T00:00:00Z",
    signingSecret: "test-signature",
  };
  const a = buildOutboxCloudEvent(input);
  expect(buildOutboxCloudEvent(input)).toEqual(a);
  for (const changed of [{ data: { id: 2 } }, { source: "/payments" }, { tenantId: "u" }]) {
    const b = buildOutboxCloudEvent({ ...input, ...changed });
    expect(b.id).not.toEqual(a.id);
    expect(b.signature).not.toEqual(a.signature);
  }
});
it.each([
  { status: "DISPATCHED" },
  { outboxState: "DISPATCHED" },
])("refuses a forged delivery acknowledgement %j", (patch) => {
  expect(r03CloudEventsUpdateSchema.safeParse({ id: "row", expectedVersion: 1, ...patch }).success).toBe(
    false
  );
});
