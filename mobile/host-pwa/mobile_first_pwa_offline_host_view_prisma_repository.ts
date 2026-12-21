import { createHmac } from "node:crypto";
import { z } from "zod";
import type { AlcalenRole, GuardDecision } from "../../apps/api/v2/src/modules/alcalen/alcalen-auth";
import type { AlcalenBatch16PrismaClient } from "../../apps/api/v2/src/modules/alcalen/alcalen-prisma-types";
import type {
  TenantCircuitBreaker,
  TenantTokenBucketLimiter,
} from "../../apps/api/v2/src/modules/alcalen/alcalen-resilience";
import {
  isHttpsSafeUrl,
  verifyHmacSignature,
} from "../../apps/api/v2/src/modules/alcalen/alcalen-resilience";
import {
  AlcalenDomainInvariantError,
  createAlcalenFeatureRouteHandlers,
  PrismaAlcalenStateRepository,
} from "../../apps/api/v2/src/modules/alcalen/alcalen-route-handler";

const mobilePwaOfflineHostCreateSchema = z.object({
  hostDeviceId: z.string().trim().min(3).max(128),
  offlineCacheScope: z.enum(["today_only", "next_7_days", "next_30_days"]),
  webAuthnEnforced: z.literal(true).default(true),
  pushEndpointUrl: z.string().url().optional(),
  lighthousePwaScore: z.number().int().min(0).max(100),
  mobileLoadLatencyMs: z.number().min(0),
  cacheAgeSeconds: z.number().int().min(0).default(0),
  syncGeneration: z.number().int().safe().min(1).default(1),
  idempotencyKey: z.string().min(4).optional(),
  pwaNodes: z.array(z.string()).optional(),
  pwaEdges: z.array(z.object({ from: z.string(), to: z.string() })).optional(),
});

const mobilePwaOfflineHostUpdateSchema = z.object({
  id: z.string().min(1),
  expectedVersion: z.number().int().min(1),
  status: z.enum(["ACTIVE", "SYNCED", "STALE", "REVOKED", "DEGRADED_FALLBACK"]).optional(),
  offlineCacheScope: z.enum(["today_only", "next_7_days", "next_30_days"]).optional(),
  webAuthnEnforced: z.literal(true).optional(),
  lighthousePwaScore: z.number().int().min(0).max(100).optional(),
  mobileLoadLatencyMs: z.number().min(0).optional(),
  cacheAgeSeconds: z.number().int().min(0).optional(),
  syncGeneration: z.number().int().safe().min(1).optional(),
});

type MobilePwaOfflineHostCreateInput = z.infer<typeof mobilePwaOfflineHostCreateSchema>;
type MobilePwaOfflineHostUpdateInput = z.infer<typeof mobilePwaOfflineHostUpdateSchema>;

interface MobilePwaOfflineHostPrismaDeps {
  prisma: Pick<AlcalenBatch16PrismaClient, "alcalenMobilePwaHostF76" | "alcalenUsageLedger">;
  resolveAuth: (req: {
    headers: Record<string, string | string[] | undefined>;
    requestedTenantId?: string;
    requiredRoles?: readonly AlcalenRole[];
  }) => Promise<GuardDecision>;
  signingSecret: string;
  circuitBreaker?: TenantCircuitBreaker;
  rateLimiter?: TenantTokenBucketLimiter;
}

interface PwaHostSnapshotEvaluation {
  pwaCompliant: boolean;
  backgroundSyncRequired: boolean;
  pushEndpointHash: string | null;
  cacheManifestDigest: string;
  manifestSignature: string;
}

function evaluatePwaHostSnapshot(
  tenantId: string,
  input: MobilePwaOfflineHostCreateInput,
  signingSecret: string,
  priorEndpointHash: string | null = null
): PwaHostSnapshotEvaluation {
  if (input.pushEndpointUrl && !isHttpsSafeUrl(input.pushEndpointUrl)) {
    throw new AlcalenDomainInvariantError(
      400,
      "UNSAFE_PUSH_ENDPOINT",
      "Push endpoint URL must use HTTPS and must not target private, loopback, or link-local hosts"
    );
  }

  const pwaCompliant =
    input.lighthousePwaScore >= 95 && input.mobileLoadLatencyMs <= 1000 && input.webAuthnEnforced;
  const backgroundSyncRequired = input.cacheAgeSeconds > 300;
  const pushEndpointHash = input.pushEndpointUrl
    ? createHmac("sha256", signingSecret).update(`${tenantId}|${input.pushEndpointUrl}`).digest("hex")
    : priorEndpointHash;

  const canonical = `${tenantId}|${input.hostDeviceId}|${input.offlineCacheScope}|${String(input.webAuthnEnforced)}|${pushEndpointHash ?? "none"}|${String(input.lighthousePwaScore)}|${String(input.mobileLoadLatencyMs)}|${String(input.cacheAgeSeconds)}|${String(input.syncGeneration)}`;
  const cacheManifestDigest = createHmac("sha256", signingSecret).update(canonical).digest("hex");
  const manifestSignature = createHmac("sha256", signingSecret).update(cacheManifestDigest).digest("hex");

  return {
    pwaCompliant,
    backgroundSyncRequired,
    pushEndpointHash,
    cacheManifestDigest,
    manifestSignature,
  };
}

function verifyPwaManifestSignature(
  cacheManifestDigest: string,
  signatureHex: string,
  signingSecret: string
): boolean {
  return verifyHmacSignature(cacheManifestDigest, signatureHex, signingSecret);
}

function buildPwaHostPayload(
  input: MobilePwaOfflineHostCreateInput,
  tenantId: string,
  signingSecret: string,
  degraded: boolean
): Record<string, unknown> {
  const evaluation = evaluatePwaHostSnapshot(tenantId, input, signingSecret);
  return {
    contractVersion: "internal.core.v1",
    featureId: "R18-F76",
    hostDeviceId: input.hostDeviceId,
    offlineCacheScope: input.offlineCacheScope,
    webAuthnEnforced: input.webAuthnEnforced,
    lighthousePwaScore: input.lighthousePwaScore,
    mobileLoadLatencyMs: input.mobileLoadLatencyMs,
    cacheAgeSeconds: input.cacheAgeSeconds,
    syncGeneration: input.syncGeneration,
    pwaCompliant: evaluation.pwaCompliant,
    backgroundSyncRequired: evaluation.backgroundSyncRequired,
    pushEndpointHash: evaluation.pushEndpointHash,
    cacheManifestDigest: evaluation.cacheManifestDigest,
    manifestSignature: evaluation.manifestSignature,
    degradedFallback: degraded,
  };
}

function createMobilePwaOfflineHostPrismaRouteHandlers(deps: MobilePwaOfflineHostPrismaDeps) {
  class DeviceRepository extends PrismaAlcalenStateRepository {
    override async updateWithOptimisticLock(
      params: Parameters<PrismaAlcalenStateRepository["updateWithOptimisticLock"]>[0]
    ) {
      const prior = await this.findActiveById(params.tenantId, params.id);
      if (!prior) return { updated: false, reason: "NOT_FOUND" } as const;
      const current = JSON.parse(prior.payloadJson);
      if (
        prior.version !== params.expectedVersion ||
        prior.status === "REVOKED" ||
        (params.payload.syncGeneration !== undefined &&
          Number(params.payload.syncGeneration) <= current.syncGeneration)
      )
        return { updated: false, reason: "VERSION_CONFLICT" } as const;
      if (params.status === "REVOKED")
        return super.updateWithOptimisticLock({
          ...params,
          payload: {
            pushEndpointHash: null,
            pwaCompliant: false,
            cacheManifestDigest: null,
            manifestSignature: null,
            backgroundSyncRequired: false,
          },
        });
      const input = mobilePwaOfflineHostCreateSchema.safeParse({
        ...current,
        ...params.payload,
        pushEndpointUrl: undefined,
      });
      if (
        !input.success ||
        (current.pushEndpointHash !== null &&
          !z
            .string()
            .regex(/^[a-f0-9]{64}$/)
            .safeParse(current.pushEndpointHash).success)
      )
        return { updated: false, reason: "VERSION_CONFLICT" } as const;
      const snapshot = evaluatePwaHostSnapshot(
        params.tenantId,
        input.data,
        deps.signingSecret,
        current.pushEndpointHash
      );
      return super.updateWithOptimisticLock({ ...params, payload: { ...params.payload, ...snapshot } });
    }
  }
  const repository = new DeviceRepository(
    "R18-F76",
    deps.prisma.alcalenMobilePwaHostF76,
    deps.prisma.alcalenUsageLedger
  );

  return createAlcalenFeatureRouteHandlers({
    featureId: "R18-F76",
    eventType: "com.meridian.r18.mobile_pwa_offline_host.v1",
    routePath: "/api/v2/alcalen/mobile-pwa-offline-host",
    repository,
    resolveAuth: deps.resolveAuth,
    signingSecret: deps.signingSecret,
    createSchema: mobilePwaOfflineHostCreateSchema,
    updateSchema: mobilePwaOfflineHostUpdateSchema,
    circuitBreaker: deps.circuitBreaker,
    rateLimiter: deps.rateLimiter,
    extractDag: (input) =>
      input.pwaNodes && input.pwaEdges ? { nodes: input.pwaNodes, edges: input.pwaEdges } : null,
    computeDomainPayload: (input, actor, degraded) =>
      buildPwaHostPayload(input, actor.tenantId, deps.signingSecret, degraded),
  });
}

export {
  createMobilePwaOfflineHostPrismaRouteHandlers,
  evaluatePwaHostSnapshot,
  mobilePwaOfflineHostCreateSchema,
  mobilePwaOfflineHostUpdateSchema,
  verifyPwaManifestSignature,
};
export type {
  MobilePwaOfflineHostCreateInput,
  MobilePwaOfflineHostPrismaDeps,
  MobilePwaOfflineHostUpdateInput,
  PwaHostSnapshotEvaluation,
};
