import { expect, it } from "vitest";
import { mobilePwaOfflineHostCreateSchema as create } from "./mobile_first_pwa_offline_host_view_prisma_repository";

const valid = {
  hostDeviceId: "ios-host-001",
  offlineCacheScope: "next_7_days",
  webAuthnEnforced: true,
  pushEndpointUrl: "https://push.alcalen.example/subscriptions/device-001",
  lighthousePwaScore: 98,
  mobileLoadLatencyMs: 620,
  cacheAgeSeconds: 420,
  syncGeneration: 2,
};
it("accepts a well-formed request before checking boundary cases", () => {
  expect(create.safeParse(valid).success).toBe(true);
});
it.each([
  { webAuthnEnforced: false },
  { syncGeneration: 1e17 },
  { syncGeneration: 0 },
])("refuses invalid fields %j", (patch) => {
  expect(create.safeParse({ ...valid, ...patch }).success).toBe(false);
});
