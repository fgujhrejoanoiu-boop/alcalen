import { generateKeyPairSync, sign } from "node:crypto";
import { expect, it } from "vitest";
import {
  releaseStatement,
  airGappedEnterpriseKitCreateSchema as schema,
  airGappedEnterpriseKitUpdateSchema as update,
  verifyRelease,
} from "./self_hosted_air_gapped_enterprise_kit_prisma_repository";

const { publicKey, privateKey } = generateKeyPairSync("ed25519");
const key = publicKey.export({ type: "spki", format: "pem" }).toString();
const input = schema.parse({
  offlineRegistryUrl: "https://registry.test/app",
  releaseTag: "v1.0",
  targetRuntime: "helm_k8s",
  zeroExternalEgressVerified: true,
  releaseEvidence: {
    issuedAt: new Date(Date.now() - 60000).toISOString(),
    expiresAt: new Date(Date.now() + 60000).toISOString(),
    artifactSha256: "a".repeat(64),
    sbomSha256: "b".repeat(64),
    signature: "0".repeat(128),
  },
});
it("requires a trusted signature covering the tenant, image, SBOM and runtime", () => {
  if (!input.releaseEvidence) throw Error("Missing evidence");
  const signature = sign(null, releaseStatement("org", input), privateKey).toString("hex");
  const signed = { ...input, releaseEvidence: { ...input.releaseEvidence, signature } };
  expect(verifyRelease("org", signed, key)).toBe(true);
  expect(verifyRelease("other", signed, key)).toBe(false);
  expect(verifyRelease("org", signed, "bad-key")).toBe(false);
  expect(verifyRelease("org", { ...signed, targetRuntime: "nomad" }, key)).toBe(false);
  for (const [issued, expires] of [
    [-5000, -1000],
    [30000, 60000],
  ]) {
    const sample = {
      ...input,
      releaseEvidence: {
        ...input.releaseEvidence,
        issuedAt: new Date(Date.now() + issued).toISOString(),
        expiresAt: new Date(Date.now() + expires).toISOString(),
      },
    };
    sample.releaseEvidence.signature = sign(null, releaseStatement("org", sample), privateKey).toString(
      "hex"
    );
    expect(verifyRelease("org", sample, key)).toBe(false);
  }
  for (const changed of [{ artifactSha256: "f".repeat(64) }, { sbomSha256: "c".repeat(64) }])
    expect(
      verifyRelease("org", { ...signed, releaseEvidence: { ...signed.releaseEvidence, ...changed } }, key)
    ).toBe(false);
});
it.each(["VERIFIED", "DEPLOYED"])("denies self-certification %s", (status) => {
  expect(update.safeParse({ id: "i", expectedVersion: 1, status }).success).toBe(false);
});
