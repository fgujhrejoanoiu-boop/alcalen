import { expect, it } from "vitest";
import { sovereignDeployCreateSchema as create } from "./sovereign_deploy_prisma_repository";

const valid = {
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
};
it("accepts a well-formed request before checking boundary cases", () => {
  expect(create.safeParse(valid).success).toBe(true);
});
it.each([
  { ociImageDigests: [] },
  { ociImageDigests: ["latest"] },
  { helmChartVersion: "nightly" },
  { clusterRegion: "../cluster" },
])("refuses invalid fields %j", (patch) => {
  expect(create.safeParse({ ...valid, ...patch }).success).toBe(false);
});
