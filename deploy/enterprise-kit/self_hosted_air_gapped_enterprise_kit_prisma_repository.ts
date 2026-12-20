import { createHash, createHmac } from "node:crypto";
import { z } from "zod";
import type { AlcalenRole, GuardDecision } from "../../apps/api/v2/src/modules/alcalen/alcalen-auth";
import type { AlcalenBatch15PrismaClient } from "../../apps/api/v2/src/modules/alcalen/alcalen-prisma-types";
import type {
  TenantCircuitBreaker,
  TenantTokenBucketLimiter,
} from "../../apps/api/v2/src/modules/alcalen/alcalen-resilience";
import { verifyHmacSignature } from "../../apps/api/v2/src/modules/alcalen/alcalen-resilience";
import {
  createAlcalenFeatureRouteHandlers,
  PrismaAlcalenStateRepository,
} from "../../apps/api/v2/src/modules/alcalen/alcalen-route-handler";

const airGappedEnterpriseKitCreateSchema = z.object({
  releaseTag: z.string().min(3),
  targetRuntime: z.enum(["helm_k8s", "docker_compose", "openshift", "nomad"]),
  offlineRegistryUrl: z.string().min(4),
  sbomFormat: z.enum(["spdx_json", "cyclonedx_json"]).default("cyclonedx_json"),
  fips140Mode: z.boolean().default(true),
  zeroExternalEgressVerified: z.boolean().default(true),
  licenseKeyRaw: z.string().min(8).optional(),
  idempotencyKey: z.string().min(4).optional(),
  kitNodes: z.array(z.string()).optional(),
  kitEdges: z.array(z.object({ from: z.string(), to: z.string() })).optional(),
});

const airGappedEnterpriseKitUpdateSchema = z.object({
  id: z.string().min(1),
  expectedVersion: z.number().int().min(1),
  status: z.enum(["ACTIVE", "VERIFIED", "DEPLOYED", "REVOKED", "DEGRADED_FALLBACK"]).optional(),
  zeroExternalEgressVerified: z.boolean().optional(),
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
  cosignBundleSignature: string;
}

function evaluateEnterpriseKitManifest(
  tenantId: string,
  input: AirGappedEnterpriseKitCreateInput,
  signingSecret: string
): EnterpriseKitManifestEvaluation {
  const airGapCompliant = input.zeroExternalEgressVerified && input.fips140Mode;
  const licenseKeyHash = input.licenseKeyRaw
    ? createHmac("sha256", signingSecret).update(`${tenantId}|${input.licenseKeyRaw}`).digest("hex")
    : null;
  const canonical = `${tenantId}|${input.releaseTag}|${input.targetRuntime}|${input.offlineRegistryUrl}|${input.sbomFormat}|${String(input.fips140Mode)}|${String(input.zeroExternalEgressVerified)}|${licenseKeyHash ?? "none"}`;
  const kitManifestDigest = createHash("sha256").update(canonical).digest("hex");
  const cosignBundleSignature = createHmac("sha256", signingSecret).update(kitManifestDigest).digest("hex");

  return {
    airGapCompliant,
    licenseKeyHash,
    kitManifestDigest,
    cosignBundleSignature,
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
    zeroExternalEgressVerified: input.zeroExternalEgressVerified,
    airGapCompliant: evaluation.airGapCompliant,
    licenseKeyHash: evaluation.licenseKeyHash,
    kitManifestDigest: evaluation.kitManifestDigest,
    cosignBundleSignature: evaluation.cosignBundleSignature,
    degradedFallback: degraded,
  };
}

function createAirGappedEnterpriseKitPrismaRouteHandlers(deps: AirGappedEnterpriseKitPrismaDeps) {
  const repository = new PrismaAlcalenStateRepository(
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
  evaluateEnterpriseKitManifest,
  verifyEnterpriseBundleSignature,
};
export type {
  AirGappedEnterpriseKitCreateInput,
  AirGappedEnterpriseKitPrismaDeps,
  AirGappedEnterpriseKitUpdateInput,
  EnterpriseKitManifestEvaluation,
};
