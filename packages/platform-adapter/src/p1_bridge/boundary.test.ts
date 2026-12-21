import { expect, it } from "vitest";
import { platformIntegrationCreateSchema as create } from "./platform_integration_prisma_repository";

const valid = {
  platformId: "P1_MERIDIAN_REVENUE_OS",
  participatingRepos: ["R12", "R18", "R20", "R22", "R26", "R29"],
  zedToken: "zed_live_2026_12_19_rev991",
  standaloneFallbackReady: true,
  sdkHopOverheadMs: 11,
  fallbackSwitchoverMs: 140,
};
it("accepts a well-formed request before checking boundary cases", () => {
  expect(create.safeParse(valid).success).toBe(true);
});
it.each([
  { zedToken: "        " },
  { participatingRepos: ["R18", "R18"] },
  { platformId: "UNTRUSTED" },
])("refuses invalid fields %j", (patch) => {
  expect(create.safeParse({ ...valid, ...patch }).success).toBe(false);
});
