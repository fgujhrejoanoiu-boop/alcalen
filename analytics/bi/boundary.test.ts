import { expect, it } from "vitest";
import { r37EmbeddedAnalyticsCreateSchema as create } from "./r37_embedded_analytics_prisma_repository";

const valid = {
  dashboardId: "exec-bookings-funnel-v1",
  embedTtlSeconds: 300,
  rlsFilters: { region: "us-east", team: "enterprise" },
  renderLatencyMs: 140,
};
it("accepts a well-formed request before checking boundary cases", () => {
  expect(create.safeParse(valid).success).toBe(true);
});
it.each([
  { rlsFilters: { tenantId: "another" } },
  { embedTtlSeconds: 901 },
  { rlsFilters: { role: "admin" } },
])("refuses invalid fields %j", (patch) => {
  expect(create.safeParse({ ...valid, ...patch }).success).toBe(false);
});
