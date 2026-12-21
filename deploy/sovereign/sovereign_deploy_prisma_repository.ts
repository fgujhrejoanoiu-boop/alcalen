import { createHash, createHmac } from "node:crypto";
import { z } from "zod";
import type { AlcalenRole, GuardDecision } from "../../apps/api/v2/src/modules/alcalen/alcalen-auth";
import type { AlcalenBatch7PrismaClient } from "../../apps/api/v2/src/modules/alcalen/alcalen-prisma-types";
import type {
  TenantCircuitBreaker,
  TenantTokenBucketLimiter,
} from "../../apps/api/v2/src/modules/alcalen/alcalen-resilience";
import {
  createAlcalenFeatureRouteHandlers,
  PrismaAlcalenStateRepository,
} from "../../apps/api/v2/src/modules/alcalen/alcalen-route-handler";

const FEATURE_ID = "R18-F31";
const EVENT_TYPE = "com.meridian.r18.air_gapped_sovereign_docker_helm_bundle.v1";
const ROUTE_PATH = "/api/v2/alcalen/air-gapped-sovereign-docker-helm-bundle";
const CONTRACT_VERSION = "internal.core.v1";
const SLA_TARGET_COLD_BOOT_SECONDS = 90;

const ociImageDigestSchema = z
  .string()
  .regex(/^sha256:[a-f0-9]{64}$/, "OCI image digest must match sha256:<64-hex>");

const sovereignDeployStatusSchema = z.enum(["ACTIVE", "RECONCILED", "ROLLED_BACK", "DEGRADED_FALLBACK"]);

const sovereignDeployCreateSchema = z.object({
  clusterRegion: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{1,126}$/),
  helmChartVersion: z
    .string()
    .max(128)
    .regex(/^v?\d+\.\d+\.\d+(?:[-+][A-Za-z0-9.-]+)?$/),
  ociImageDigests: z.array(ociImageDigestSchema).min(1).max(256),
  airGappedMode: z.boolean().default(true),
  coldBootSeconds: z.number().min(0),
  idempotencyKey: z.string().min(4).optional(),
  gitopsNodes: z.array(z.string()).optional(),
  gitopsEdges: z.array(z.object({ from: z.string(), to: z.string() })).optional(),
});

const sovereignDeployUpdateSchema = z.object({
  id: z.string().min(1),
  expectedVersion: z.number().int().min(1),
  status: z.enum(["ACTIVE", "DEGRADED_FALLBACK"]).optional(),
  coldBootSeconds: z.number().min(0).optional(),
});

type SovereignDeployStatus = z.infer<typeof sovereignDeployStatusSchema>;
type SovereignDeployCreateInput = z.infer<typeof sovereignDeployCreateSchema>;
type SovereignDeployUpdateInput = z.infer<typeof sovereignDeployUpdateSchema>;

interface AirGappedBundleDigestInput {
  tenantId: string;
  clusterRegion: string;
  helmChartVersion: string;
  ociImageDigests: readonly string[];
  airGappedMode: boolean;
}

interface SovereignDeployPrismaDeps {
  prisma: Pick<AlcalenBatch7PrismaClient, "alcalenDeploymentReleaseMetaF31" | "alcalenUsageLedger">;
  resolveAuth: (req: {
    headers: Record<string, string | string[] | undefined>;
    requestedTenantId?: string;
    requiredRoles?: readonly AlcalenRole[];
  }) => Promise<GuardDecision>;
  signingSecret: string;
  circuitBreaker?: TenantCircuitBreaker;
  rateLimiter?: TenantTokenBucketLimiter;
}

function computeAirGappedBundleDigest(params: AirGappedBundleDigestInput): string {
  const sortedDigests = Array.from(new Set(params.ociImageDigests)).sort();
  const canonical = [
    `feature:${FEATURE_ID}`,
    `contract:${CONTRACT_VERSION}`,
    `tenant:${params.tenantId}`,
    `region:${params.clusterRegion.toLowerCase()}`,
    `chart:${params.helmChartVersion.trim()}`,
    `airGapped:${String(params.airGappedMode)}`,
    `images:${sortedDigests.join(",")}`,
  ].join("\n");
  return createHash("sha256").update(canonical, "utf8").digest("hex");
}

function buildSovereignDeployManifest(
  input: SovereignDeployCreateInput,
  tenantId: string,
  degraded: boolean,
  signingSecret?: string
): Record<string, unknown> {
  const sortedDigests = Array.from(new Set(input.ociImageDigests)).sort();
  const bundleManifestDigest = computeAirGappedBundleDigest({
    tenantId,
    clusterRegion: input.clusterRegion,
    helmChartVersion: input.helmChartVersion,
    ociImageDigests: sortedDigests,
    airGappedMode: input.airGappedMode,
  });
  const bundleManifestSignature = signingSecret
    ? createHmac("sha256", signingSecret).update(bundleManifestDigest, "utf8").digest("hex")
    : null;
  const slaCompliant = input.coldBootSeconds < SLA_TARGET_COLD_BOOT_SECONDS;

  return {
    featureId: FEATURE_ID,
    contractVersion: CONTRACT_VERSION,
    clusterRegion: input.clusterRegion,
    helmChartVersion: input.helmChartVersion,
    ociImageDigests: sortedDigests,
    imageCount: sortedDigests.length,
    airGappedMode: input.airGappedMode,
    bundleManifestDigest,
    bundleManifestSignature,
    coldBootSeconds: input.coldBootSeconds,
    slaTargetColdBootSeconds: SLA_TARGET_COLD_BOOT_SECONDS,
    slaCompliant,
    degradedFallback: degraded,
  };
}

function createSovereignDeployPrismaRouteHandlers(deps: SovereignDeployPrismaDeps) {
  class LifecycleRepository extends PrismaAlcalenStateRepository {
    override async updateWithOptimisticLock(
      params: Parameters<PrismaAlcalenStateRepository["updateWithOptimisticLock"]>[0]
    ) {
      const row = await this.findActiveById(params.tenantId, params.id);
      if (!row) return { updated: false, reason: "NOT_FOUND" } as const;
      const conflict = { updated: false, reason: "VERSION_CONFLICT" } as const;
      if (row.version !== params.expectedVersion) return conflict;
      const measurement = params.payload.coldBootSeconds;
      if (typeof measurement === "number")
        return super.updateWithOptimisticLock({
          ...params,
          payload: { ...params.payload, slaCompliant: measurement < 90 },
        });
      return super.updateWithOptimisticLock(params);
    }
  }
  const repository = new LifecycleRepository(
    FEATURE_ID,
    deps.prisma.alcalenDeploymentReleaseMetaF31,
    deps.prisma.alcalenUsageLedger
  );

  return createAlcalenFeatureRouteHandlers<SovereignDeployCreateInput, SovereignDeployUpdateInput>({
    featureId: FEATURE_ID,
    eventType: EVENT_TYPE,
    routePath: ROUTE_PATH,
    repository,
    resolveAuth: deps.resolveAuth,
    signingSecret: deps.signingSecret,
    createSchema: sovereignDeployCreateSchema,
    updateSchema: sovereignDeployUpdateSchema,
    circuitBreaker: deps.circuitBreaker,
    rateLimiter: deps.rateLimiter,
    extractDag: (input) =>
      input.gitopsNodes && input.gitopsEdges ? { nodes: input.gitopsNodes, edges: input.gitopsEdges } : null,
    computeDomainPayload: (input, actor, degraded) =>
      buildSovereignDeployManifest(input, actor.tenantId, degraded, deps.signingSecret),
  });
}

export {
  buildSovereignDeployManifest,
  computeAirGappedBundleDigest,
  CONTRACT_VERSION,
  createSovereignDeployPrismaRouteHandlers,
  EVENT_TYPE,
  FEATURE_ID,
  ociImageDigestSchema,
  ROUTE_PATH,
  SLA_TARGET_COLD_BOOT_SECONDS,
  sovereignDeployCreateSchema,
  sovereignDeployStatusSchema,
  sovereignDeployUpdateSchema,
};
export type {
  AirGappedBundleDigestInput,
  SovereignDeployCreateInput,
  SovereignDeployPrismaDeps,
  SovereignDeployStatus,
  SovereignDeployUpdateInput,
};
