import { expect } from "vitest";
import * as primary from "../../apps/web/app/api/v2/alcalen/account-ownership-territory-router/route";
import * as alias from "../../apps/web/app/api/v2/alcalen/territory-router/route";
import { runDurabilityChecks } from "./feature-durability";

runDurabilityChecks(
  "R18-F42",
  ["account-ownership-territory-router", primary],
  ["territory-router", alias],
  {
    accountDomain: "Enterprise-Example.io",
    geoRegion: "NA",
    firmographicTier: "enterprise",
    ownerAeId: "ae-na-west-14",
    crmDeltaCursor: "crm-cur-2026-09",
    routeAccuracyPct: 99.9,
    territoryNodes: ["crm-ingest", "geo-matcher", "ae-owner"],
    territoryEdges: [
      { from: "crm-ingest", to: "geo-matcher" },
      { from: "geo-matcher", to: "ae-owner" },
    ],
  },
  {
    invalid: [
      [{ accountDomain: "https://untrusted.invalid" }, 400],
      [{ ownerAeId: "  " }, 400],
      [{ crmDeltaCursor: " " }, 400],
    ],
  },
  {
    "binds the edited accuracy and preserves the opaque cursor digest": async ({ create, patch }) => {
      const row = await create();
      await patch(row, { status: "SYNCED" }, 400);
      const changed = await patch(row, { routeAccuracyPct: 99.7 });
      const value = JSON.parse(changed.payloadJson);
      const prior = JSON.parse(row.payloadJson);
      expect(value.slaCompliant).toBe(false);
      expect(value.routeSignature).not.toBe(prior.routeSignature);
      expect(value.crmDeltaCursorDigest).toBe(prior.crmDeltaCursorDigest);
      expect(value.crmDeltaCursor).toBeUndefined();
      expect(JSON.parse((await patch(changed, { routeAccuracyPct: 99.8 })).payloadJson).slaCompliant).toBe(
        true
      );
    },
  }
);
