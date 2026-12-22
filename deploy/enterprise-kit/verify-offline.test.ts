import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import {
  airGappedEnterpriseKitCreateSchema,
  releaseStatement,
} from "./self_hosted_air_gapped_enterprise_kit_prisma_repository";
import { verifyBundle } from "./verify-offline";

it.each([
  "spdx_json",
  "cyclonedx_json",
])("checks offline %s files against a signed statement", async (format) => {
  const dir = await mkdtemp(join(tmpdir(), "offline-kit-"));
  try {
    const bytes = Buffer.alloc(131073, 17);
    const raw = JSON.stringify(
      format === "spdx_json"
        ? { spdxVersion: "SPDX-2.3", packages: [{ name: "app" }] }
        : { bomFormat: "CycloneDX", specVersion: "1.6", components: [{ name: "app" }] }
    );
    const bundle = join(dir, "app.bin"),
      sbom = join(dir, "sbom.json");
    await writeFile(bundle, bytes);
    await writeFile(sbom, raw);
    const { privateKey, publicKey } = generateKeyPairSync("ed25519");
    const key = publicKey.export({ type: "spki", format: "pem" }).toString();
    const input = airGappedEnterpriseKitCreateSchema.parse({
      offlineRegistryUrl: "https://registry.test/kit",
      releaseTag: "v1.3.0",
      targetRuntime: "nomad",
      sbomFormat: format,
      zeroExternalEgressVerified: true,
      releaseEvidence: {
        issuedAt: new Date(Date.now() - 30000).toISOString(),
        expiresAt: new Date(Date.now() + 60000).toISOString(),
        artifactSha256: createHash("sha256").update(bytes).digest("hex"),
        sbomSha256: createHash("sha256").update(raw).digest("hex"),
        signature: "0".repeat(128),
      },
    });
    if (!input.releaseEvidence) throw Error("Missing statement");
    input.releaseEvidence.signature = sign(null, releaseStatement("team-42", input), privateKey).toString(
      "hex"
    );
    expect(await verifyBundle("team-42", input, bundle, sbom, key)).toMatchObject({
      releaseTag: "v1.3.0",
      bytes: bytes.length,
    });
    await expect(verifyBundle("team-43", input, bundle, sbom, key)).rejects.toThrow("untrusted");
    const link = join(dir, "link");
    await symlink(bundle, link);
    await expect(verifyBundle("team-42", input, link, sbom, key)).rejects.toThrow();
    await writeFile(bundle, "replaced");
    await expect(verifyBundle("team-42", input, bundle, sbom, key)).rejects.toThrow("Artifact digest");
    await writeFile(sbom, "different");
    await expect(verifyBundle("team-42", input, bundle, sbom, key)).rejects.toThrow("SBOM digest");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
