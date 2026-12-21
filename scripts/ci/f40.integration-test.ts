import { expect } from "vitest";
import * as primary from "../../apps/web/app/api/v2/alcalen/final-platform-integration/route";
import * as alias from "../../apps/web/app/api/v2/alcalen/platform-integration/route";
import { runDurabilityChecks } from "./feature-durability";

runDurabilityChecks(
  "R18-F40",
  ["final-platform-integration", primary],
  ["platform-integration", alias],
  {
    platformId: "P1_MERIDIAN_REVENUE_OS",
    participatingRepos: ["R12", "R18", "R20", "R22", "R26", "R29"],
    zedToken: "zed_live_2026_12_19_rev991",
    standaloneFallbackReady: true,
    sdkHopOverheadMs: 11,
    fallbackSwitchoverMs: 140,
  },
  {
    invalid: [
      [{ zedToken: "        " }, 400],
      [{ participatingRepos: ["R18", "R18"] }, 400],
      [{ platformId: "UNTRUSTED" }, 400],
    ],
  },
  {
    "withdraws binding on fallback and rejects a forged rebind": async ({ create, patch }) => {
      const row = await create();
      const next = await patch(row, { status: "STANDALONE_FALLBACK", sdkHopOverheadMs: 25 });
      expect(JSON.parse(next.payloadJson)).toMatchObject({
        bindingDigest: null,
        zedTokenAttestation: null,
        hopSlaCompliant: false,
        slaCompliant: false,
      });
      await patch(next, { status: "BOUND" }, 400);
    },
  }
);
