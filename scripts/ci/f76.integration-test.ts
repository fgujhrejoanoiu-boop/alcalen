import { expect } from "vitest";
import * as primary from "../../apps/web/app/api/v2/alcalen/mobile-first-pwa-offline-host-view/route";
import * as alias from "../../apps/web/app/api/v2/alcalen/mobile-pwa-offline-host/route";
import { verifyPwaManifestSignature } from "../../mobile/host-pwa/mobile_first_pwa_offline_host_view_prisma_repository";
import { runDurabilityChecks } from "./feature-durability";

runDurabilityChecks(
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
  },
  {
    "renews a bound manifest, rejects generation reuse and irreversibly revokes the binding": async ({
      create,
      patch,
      secret,
    }) => {
      const saved = await create();
      const initial = JSON.parse(saved.payloadJson);
      await patch(saved, { syncGeneration: 2 }, 409);
      const fresh = await patch(saved, {
        offlineCacheScope: "today_only",
        syncGeneration: 3,
        cacheAgeSeconds: 0,
        status: "SYNCED",
        lighthousePwaScore: 75,
      });
      const data = JSON.parse(fresh.payloadJson);
      expect(data).toMatchObject({
        pushEndpointHash: initial.pushEndpointHash,
        backgroundSyncRequired: false,
        pwaCompliant: false,
        syncGeneration: 3,
      });
      expect(data.cacheManifestDigest).not.toBe(initial.cacheManifestDigest);
      expect(verifyPwaManifestSignature(data.cacheManifestDigest, data.manifestSignature, secret)).toBe(true);
      expect(verifyPwaManifestSignature(data.cacheManifestDigest, initial.manifestSignature, secret)).toBe(
        false
      );
      const revoked = await patch(fresh, { status: "REVOKED" });
      expect(JSON.parse(revoked.payloadJson)).toMatchObject({
        pushEndpointHash: null,
        cacheManifestDigest: null,
        manifestSignature: null,
        backgroundSyncRequired: false,
        pwaCompliant: false,
      });
      await patch(revoked, { status: "ACTIVE", syncGeneration: 4 }, 409);
    },
  }
);
