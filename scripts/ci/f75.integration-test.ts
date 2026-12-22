import { expect } from "vitest";
import * as primary from "../../apps/web/app/api/v2/alcalen/air-gapped-enterprise-kit/route";
import * as alias from "../../apps/web/app/api/v2/alcalen/self-hosted-air-gapped-enterprise-kit/route";
import { runDurabilityChecks } from "./feature-durability";

runDurabilityChecks(
  "R18-F75",
  ["air-gapped-enterprise-kit", primary],
  ["self-hosted-air-gapped-enterprise-kit", alias],
  {
    releaseTag: "v18.15.0-airgap",
    targetRuntime: "helm_k8s",
    offlineRegistryUrl: "https://registry.internal.corp/alcalen",
    sbomFormat: "cyclonedx_json",
    fips140Mode: true,
    zeroExternalEgressVerified: true,
    licenseKeyRaw: "ALCALEN-ENT-SECRET-KEY-987654",
  },
  {
    invalid: [
      [{ offlineRegistryUrl: "http://registry.invalid" }, 400],
      [{ offlineRegistryUrl: "https://login:password@registry.invalid/" }, 400],
    ],
    excluded: ["licenseKeyRaw"],
  },
  {
    "clears installation authority and cannot be reactivated": async ({ create, patch }) => {
      const row = await create();
      await patch(row, { zeroExternalEgressVerified: true }, 400);
      const closed = await patch(row, { status: "REVOKED" });
      expect(JSON.parse(closed.payloadJson)).toMatchObject({
        manifestHmac: null,
        releaseEvidence: null,
        licenseKeyHash: null,
        airGapCompliant: false,
        zeroExternalEgressVerified: false,
      });
      await patch(closed, { status: "ACTIVE" }, 409);
    },
  }
);
