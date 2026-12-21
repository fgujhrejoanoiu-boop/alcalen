import * as primary from "../../apps/web/app/api/v2/alcalen/mobile-first-pwa-offline-host-view/route";
import * as alias from "../../apps/web/app/api/v2/alcalen/mobile-pwa-offline-host/route";
import { verifyFeatureRoutes } from "./feature-route-contract";

verifyFeatureRoutes(
  "R18-F76",
  ["mobile-first-pwa-offline-host-view", primary],
  ["mobile-pwa-offline-host", alias],
  {
    hostDeviceId: "ios-host-001",
    offlineCacheScope: "next_7_days",
    webAuthnEnforced: true,
    pushEndpointUrl: "https://push.alcalen.example/subscriptions/device-001",
    lighthousePwaScore: 98,
    mobileLoadLatencyMs: 620,
    cacheAgeSeconds: 420,
    syncGeneration: 2,
  },
  {
    invalid: [
      [{ webAuthnEnforced: false }, 400],
      [{ syncGeneration: 1e17 }, 400],
      [{ syncGeneration: 0 }, 400],
    ],
  }
);
