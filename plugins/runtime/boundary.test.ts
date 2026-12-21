import { expect, it } from "vitest";
import { pluginRuntimeCreateSchema as create } from "./plugin_runtime_prisma_repository";

const valid = {
  extensionId: "ext-crm-enricher",
  versionSemver: "1.4.2",
  hookEvent: "booking.created",
  requestedCapabilities: ["bookings:read", "webhooks:emit"],
  memoryLimitMb: 64,
  coldStartMs: 12,
};
it("accepts a well-formed request before checking boundary cases", () => {
  expect(create.safeParse(valid).success).toBe(true);
});
it.each([
  { versionSemver: "latest" },
  { requestedCapabilities: ["*:*"] },
  { requestedCapabilities: ["bookings:read", "bookings:read"] },
])("refuses invalid fields %j", (patch) => {
  expect(create.safeParse({ ...valid, ...patch }).success).toBe(false);
});
