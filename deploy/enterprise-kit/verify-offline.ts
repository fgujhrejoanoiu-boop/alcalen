import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { open } from "node:fs/promises";
import process from "node:process";
import { z } from "zod";
import {
  airGappedEnterpriseKitCreateSchema,
  verifyRelease,
} from "./self_hosted_air_gapped_enterprise_kit_prisma_repository";

async function readFileEvidence(path: string, limit?: number) {
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const before = await handle.stat();
    if (!before.isFile() || before.size === 0 || (limit && before.size > limit))
      throw Error("Missing or oversized release file");
    const digest = createHash("sha256");
    const buffers: Buffer[] = [];
    let read = 0;
    for await (const chunk of handle.createReadStream({ autoClose: false })) {
      read += chunk.length;
      if (read > before.size) throw Error("Release changed while reading");
      digest.update(chunk);
      if (limit) buffers.push(chunk);
    }
    const after = await handle.stat();
    if (before.ctimeMs !== after.ctimeMs || read !== before.size)
      throw Error("Release changed while reading");
    return { sha256: digest.digest("hex"), bytes: read, content: Buffer.concat(buffers) };
  } finally {
    await handle.close();
  }
}
async function verifyBundle(
  tenantId: string,
  manifest: unknown,
  bundlePath: string,
  sbomPath: string,
  publicKey: string
) {
  const input = airGappedEnterpriseKitCreateSchema.parse(manifest);
  const evidence = input.releaseEvidence;
  if (
    !tenantId ||
    !evidence ||
    !input.fips140Mode ||
    !input.zeroExternalEgressVerified ||
    !verifyRelease(tenantId, input, publicKey)
  )
    throw Error("Missing, expired or untrusted release statement");
  const sbom = await readFileEvidence(sbomPath, 32 * 1024 * 1024);
  if (sbom.sha256 !== evidence.sbomSha256) throw Error("SBOM digest mismatch");
  const document = JSON.parse(sbom.content.toString("utf8"));
  if (input.sbomFormat === "cyclonedx_json") {
    z.object({
      bomFormat: z.literal("CycloneDX"),
      specVersion: z.string().min(1),
      components: z.array(z.object({ name: z.string().min(1) })).min(1),
    }).parse(document);
  } else {
    z.object({
      spdxVersion: z.string().startsWith("SPDX-"),
      packages: z.array(z.object({ name: z.string().min(1) })).min(1),
    }).parse(document);
  }
  const bundle = await readFileEvidence(bundlePath);
  if (bundle.sha256 !== evidence.artifactSha256) throw Error("Artifact digest mismatch");
  if (!verifyRelease(tenantId, input, publicKey)) throw Error("Release expired while verifying files");
  return {
    releaseTag: input.releaseTag,
    artifactSha256: bundle.sha256,
    sbomSha256: sbom.sha256,
    bytes: bundle.bytes,
    validUntil: evidence.expiresAt,
  };
}
async function run() {
  const [tenant, manifestPath, archive, sbom, keyPath] = process.argv.slice(2);
  if (!tenant || !manifestPath || !archive || !sbom || !keyPath)
    throw Error("Expected tenant ID, manifest, bundle, SBOM and trusted public key");
  const manifest = await readFileEvidence(manifestPath, 1024 * 1024);
  const key = await readFileEvidence(keyPath, 16384);
  const result = await verifyBundle(
    tenant,
    JSON.parse(manifest.content.toString("utf8")),
    archive,
    sbom,
    key.content.toString("utf8")
  );
  process.stdout.write(JSON.stringify(result) + "\n");
}
if (require.main === module)
  run().catch(() => {
    process.stderr.write(
      "Release verification failed. Check the trusted key, signed window, bundle and SBOM.\n"
    );
    process.exitCode = 1;
  });
export { verifyBundle };
