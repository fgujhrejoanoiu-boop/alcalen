import * as primary from "../../apps/web/app/api/v2/alcalen/air-gapped-enterprise-kit/route";
import * as alias from "../../apps/web/app/api/v2/alcalen/self-hosted-air-gapped-enterprise-kit/route";
import { verifyFeatureRoutes } from "./feature-route-contract";

verifyFeatureRoutes(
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
  }
);
