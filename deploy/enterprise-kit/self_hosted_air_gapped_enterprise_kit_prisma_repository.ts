import { createHash, createHmac, createPublicKey, verify } from "node:crypto";
import { z } from "zod";
import type { AlcalenRole, GuardDecision } from "../../apps/api/v2/src/modules/alcalen/alcalen-auth";
import { runtimeEnv } from "../../apps/api/v2/src/modules/alcalen/alcalen-env";
import type { AlcalenBatch15PrismaClient } from "../../apps/api/v2/src/modules/alcalen/alcalen-prisma-types";
import type {
  TenantCircuitBreaker,
  TenantTokenBucketLimiter,
} from "../../apps/api/v2/src/modules/alcalen/alcalen-resilience";
import { verifyHmacSignature } from "../../apps/api/v2/src/modules/alcalen/alcalen-resilience";
import {
  AlcalenDomainInvariantError,
  createAlcalenFeatureRouteHandlers,
  PrismaAlcalenStateRepository,
} from "../../apps/api/v2/src/modules/alcalen/alcalen-route-handler";

const airGappedEnterpriseKitCreateSchema = z.object({
  releaseTag: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{2,126}$/),
  targetRuntime: z.enum(["helm_k8s", "docker_compose", "openshift", "nomad"]),
  offlineRegistryUrl: z
    .string()
    .url()
    .refine((v) => {
      try {
        const url = new URL(v);
        return url.protocol === "https:" && !url.username && !url.password && !url.search && !url.hash;
      } catch {
        return false;
      }
    }, "Expected credential-free HTTPS registry"),
  releaseEvidence: z
    .object({
      issuedAt: z.string().datetime(),
      expiresAt: z.string().datetime(),
      artifactSha256: z.string().regex(/^[a-f0-9]{64}$/),
      sbomSha256: z.string().regex(/^[a-f0-9]{64}$/),
      signature: z.string().regex(/^[a-f0-9]{128}$/),
    })
    .strict()
    .optional(),
  sbomFormat: z.enum(["spdx_json", "cyclonedx_json"]).default("cyclonedx_json"),
  fips140Mode: z.boolean().default(true),
  zeroExternalEgressVerified: z.boolean().default(false),
  licenseKeyRaw: z.string().min(8).optional(),
  idempotencyKey: z.string().min(4).optional(),
  kitNodes: z.array(z.string()).optional(),
  kitEdges: z.array(z.object({ from: z.string(), to: z.string() })).optional(),
});

const airGappedEnterpriseKitUpdateSchema = z.object({
  id: z.string().min(1),
  expectedVersion: z.number().int().min(1),
  status: z.enum(["ACTIVE", "REVOKED", "DEGRADED_FALLBACK"]).optional(),
  zeroExternalEgressVerified: z.never().optional(),
});

type AirGappedEnterpriseKitCreateInput = z.infer<typeof airGappedEnterpriseKitCreateSchema>;
type AirGappedEnterpriseKitUpdateInput = z.infer<typeof airGappedEnterpriseKitUpdateSchema>;

interface AirGappedEnterpriseKitPrismaDeps {
  prisma: Pick<AlcalenBatch15PrismaClient, "alcalenAirGappedEnterpriseKitF75" | "alcalenUsageLedger">;
  resolveAuth: (req: {
    headers: Record<string, string | string[] | undefined>;
    requestedTenantId?: string;
    requiredRoles?: readonly AlcalenRole[];
  }) => Promise<GuardDecision>;
  signingSecret: string;
  circuitBreaker?: TenantCircuitBreaker;
  rateLimiter?: TenantTokenBucketLimiter;
}

interface EnterpriseKitManifestEvaluation {
  airGapCompliant: boolean;
  licenseKeyHash: string | null;
  kitManifestDigest: string;
  manifestHmac: string;
}

function releaseStatement(tenantId: string, input: AirGappedEnterpriseKitCreateInput): Buffer {
  return Buffer.from(
    JSON.stringify([
      "airgap.release.v2",
      tenantId,
      input.releaseTag,
      input.targetRuntime,
      input.offlineRegistryUrl,
      input.sbomFormat,
      input.fips140Mode,
      input.zeroExternalEgressVerified,
      input.releaseEvidence?.issuedAt,
      input.releaseEvidence?.expiresAt,
      input.releaseEvidence?.artifactSha256,
      input.releaseEvidence?.sbomSha256,
    ])
  );
}
function verifyRelease(
  tenantId: string,
  input: AirGappedEnterpriseKitCreateInput,
  key = runtimeEnv.ALCALEN_RELEASE_PUBLIC_KEY
): boolean {
  if (!key || !input.releaseEvidence) return false;
  const now = Date.now();
  if (
    !(Date.parse(input.releaseEvidence.issuedAt) <= now && now < Date.parse(input.releaseEvidence.expiresAt))
  )
    return false;
  try {
    const publicKey = createPublicKey(key);
    return (
      publicKey.asymmetricKeyType === "ed25519" &&
      verify(
        null,
        releaseStatement(tenantId, input),
        publicKey,
        Buffer.from(input.releaseEvidence.signature, "hex")
      )
    );
  } catch {
    return false;
  }
}
function evaluateEnterpriseKitManifest(
  tenantId: string,
  input: AirGappedEnterpriseKitCreateInput,
  signingSecret: string
): EnterpriseKitManifestEvaluation {
  const airGapCompliant =
    input.zeroExternalEgressVerified && input.fips140Mode && verifyRelease(tenantId, input);
  const licenseKeyHash = input.licenseKeyRaw
    ? createHmac("sha256", signingSecret).update(`${tenantId}|${input.licenseKeyRaw}`).digest("hex")
    : null;
  const canonical = JSON.stringify([releaseStatement(tenantId, input).toString("utf8"), licenseKeyHash]);
  const kitManifestDigest = createHash("sha256").update(canonical).digest("hex");
  const manifestHmac = createHmac("sha256", signingSecret).update(kitManifestDigest).digest("hex");

  return {
    airGapCompliant,
    licenseKeyHash,
    kitManifestDigest,
    manifestHmac,
  };
}

function verifyEnterpriseBundleSignature(
  kitManifestDigest: string,
  signatureHex: string,
  signingSecret: string
): boolean {
  return verifyHmacSignature(kitManifestDigest, signatureHex, signingSecret);
}

function buildEnterpriseKitPayload(
  input: AirGappedEnterpriseKitCreateInput,
  tenantId: string,
  signingSecret: string,
  degraded: boolean
): Record<string, unknown> {
  const evaluation = evaluateEnterpriseKitManifest(tenantId, input, signingSecret);
  return {
    contractVersion: "internal.core.v1",
    featureId: "R18-F75",
    releaseTag: input.releaseTag,
    targetRuntime: input.targetRuntime,
    offlineRegistryUrl: input.offlineRegistryUrl,
    sbomFormat: input.sbomFormat,
    fips140Mode: input.fips140Mode,
    zeroExternalEgressVerified: evaluation.airGapCompliant,
    releaseEvidence: input.releaseEvidence,
    releaseAuthorityValidAtRegistration: verifyRelease(tenantId, input),
    localBundleCheckRequired: true,
    reportedZeroEgress: input.zeroExternalEgressVerified,
    airGapCompliant: !degraded && evaluation.airGapCompliant,
    licenseKeyHash: evaluation.licenseKeyHash,
    kitManifestDigest: evaluation.kitManifestDigest,
    manifestHmac: evaluation.manifestHmac,
    degradedFallback: degraded,
  };
}

function createAirGappedEnterpriseKitPrismaRouteHandlers(deps: AirGappedEnterpriseKitPrismaDeps) {
  class DecisionRepository extends PrismaAlcalenStateRepository {
    override async createOrDeduplicate(
      params: Parameters<PrismaAlcalenStateRepository["createOrDeduplicate"]>[0]
    ) {
      const result = await super.createOrDeduplicate(params);
      if (result.deduplicated) {
        const data = JSON.parse(result.record.payloadJson);
        if (
          result.record.status === "REVOKED" ||
          ((data.airGapCompliant || data.releaseAuthorityValidAtRegistration) &&
            !params.payload.releaseAuthorityValidAtRegistration)
        )
          throw new AlcalenDomainInvariantError(
            409,
            "RELEASE_INVALID",
            "Recheck the release authority and validity period"
          );
      }
      return result;
    }
    override async updateWithOptimisticLock(
      params: Parameters<PrismaAlcalenStateRepository["updateWithOptimisticLock"]>[0]
    ) {
      const row = await this.findActiveById(params.tenantId, params.id);
      if (!row) return { updated: false, reason: "NOT_FOUND" } as const;
      if (row.version !== params.expectedVersion || row.status === "REVOKED")
        return { updated: false, reason: "VERSION_CONFLICT" } as const;
      if (params.status === "REVOKED")
        return super.updateWithOptimisticLock({
          ...params,
          payload: {
            airGapCompliant: false,
            zeroExternalEgressVerified: false,
            licenseKeyHash: null,
            manifestHmac: null,
            releaseEvidence: null,
          },
        });
      return super.updateWithOptimisticLock(params);
    }
  }
  const repository = new DecisionRepository(
    "R18-F75",
    deps.prisma.alcalenAirGappedEnterpriseKitF75,
    deps.prisma.alcalenUsageLedger
  );

  return createAlcalenFeatureRouteHandlers({
    featureId: "R18-F75",
    eventType: "com.meridian.r18.self_hosted_air_gapped_enterprise_kit.v1",
    routePath: "/api/v2/alcalen/self-hosted-air-gapped-enterprise-kit",
    repository,
    resolveAuth: deps.resolveAuth,
    signingSecret: deps.signingSecret,
    createSchema: airGappedEnterpriseKitCreateSchema,
    updateSchema: airGappedEnterpriseKitUpdateSchema,
    circuitBreaker: deps.circuitBreaker,
    rateLimiter: deps.rateLimiter,
    extractDag: (input) =>
      input.kitNodes && input.kitEdges ? { nodes: input.kitNodes, edges: input.kitEdges } : null,
    computeDomainPayload: (input, actor, degraded) =>
      buildEnterpriseKitPayload(input, actor.tenantId, deps.signingSecret, degraded),
  });
}

export {
  airGappedEnterpriseKitCreateSchema,
  airGappedEnterpriseKitUpdateSchema,
  createAirGappedEnterpriseKitPrismaRouteHandlers,
  releaseStatement,
  verifyRelease,
  evaluateEnterpriseKitManifest,
  verifyEnterpriseBundleSignature,
};
export type {
  AirGappedEnterpriseKitCreateInput,
  AirGappedEnterpriseKitPrismaDeps,
  AirGappedEnterpriseKitUpdateInput,
  EnterpriseKitManifestEvaluation,
};
