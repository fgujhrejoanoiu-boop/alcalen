import * as primary from "../../apps/web/app/api/v2/alcalen/air-gapped-sovereign-docker-helm-bundle/route";
import * as alias from "../../apps/web/app/api/v2/alcalen/sovereign-deploy/route";
import { verifyFeatureRoutes } from "./feature-route-contract";

verifyFeatureRoutes(
  "R18-F31",
  ["air-gapped-sovereign-docker-helm-bundle", primary],
  ["sovereign-deploy", alias],
  {
    clusterRegion: "eu-sovereign-de-1",
    helmChartVersion: "2.4.0",
    ociImageDigests: [
      "sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
      "sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    ],
    airGappedMode: true,
    coldBootSeconds: 62,
    gitopsNodes: ["oci-mirror", "helm-render", "argocd-sync", "cluster-ready"],
    gitopsEdges: [
      { from: "oci-mirror", to: "helm-render" },
      { from: "helm-render", to: "argocd-sync" },
      { from: "argocd-sync", to: "cluster-ready" },
    ],
  },
  {
    invalid: [
      [{ ociImageDigests: [] }, 400],
      [{ ociImageDigests: ["latest"] }, 400],
      [{ helmChartVersion: "nightly" }, 400],
      [{ clusterRegion: "../cluster" }, 400],
    ],
  }
);
