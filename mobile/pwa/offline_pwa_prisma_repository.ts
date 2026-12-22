import { createHash, createHmac } from "node:crypto";
import type { PrismaTransaction } from "@calcom/prisma";
import { z } from "zod";
import type { AlcalenRole, GuardDecision } from "../../apps/api/v2/src/modules/alcalen/alcalen-auth";
import type { AlcalenBatch7PrismaClient } from "../../apps/api/v2/src/modules/alcalen/alcalen-prisma-types";
import {
  isHttpsSafeUrl,
  type TenantCircuitBreaker,
  type TenantTokenBucketLimiter,
} from "../../apps/api/v2/src/modules/alcalen/alcalen-resilience";
import {
  createAlcalenFeatureRouteHandlers,
  PrismaAlcalenStateRepository,
} from "../../apps/api/v2/src/modules/alcalen/alcalen-route-handler";
import { conflict as invalidDevice, receiveBatch } from "./device-cursor";

const SLA_TARGET_LIGHTHOUSE_SCORE = 95;
const CONTRACT_VERSION = "internal.core.v1";

const offlineSyncStatusSchema = z.enum(["ACTIVE", "SYNCED", "CONFLICT_QUEUED", "DEGRADED_FALLBACK"]);

const storageEngineSchema = z.enum(["indexeddb", "opfs"]);

const mutationActionSchema = z.enum(["upsert", "delete"]);

const pendingMutationSchema = z.object({
  opId: z.string().min(1),
  entityId: z.string().min(1),
  seq: z.number().int().safe().min(0),
  action: mutationActionSchema,
});

const offlinePwaCreateSchema = z
  .object({
    deviceId: z.string().min(1),
    storageEngine: storageEngineSchema,
    lastSyncedSeq: z.number().int().safe().min(0),
    pendingMutations: z.array(pendingMutationSchema).max(1000).default([]),
    vapidPushEndpoint: z
      .string()
      .url()
      .refine(isHttpsSafeUrl, "vapidPushEndpoint must be a safe HTTPS URL")
      .optional(),
    lighthousePwaScore: z.number().min(0).max(100).default(98),
    idempotencyKey: z.string().min(4).optional(),
    syncNodes: z.array(z.string()).optional(),
    syncEdges: z.array(z.object({ from: z.string(), to: z.string() })).optional(),
  })
  .refine((input) => {
    const mutations = input.pendingMutations.slice().sort((a, b) => a.seq - b.seq);
    const seen = new Map<string, string>();
    let next = input.lastSyncedSeq;
    for (const mutation of mutations) {
      const value = JSON.stringify([mutation.seq, mutation.entityId, mutation.action]);
      const prior = seen.get(mutation.opId);
      if (prior !== undefined) {
        if (prior !== value) return false;
        continue;
      }
      seen.set(mutation.opId, value);
      if (mutation.seq <= input.lastSyncedSeq) continue;
      if (mutation.seq !== next + 1) return false;
      next = mutation.seq;
    }
    return true;
  }, "Conflicting operation ID, duplicate sequence or missing operation");

const offlinePwaUpdateSchema = z.object({
  id: z.string().min(1),
  expectedVersion: z.number().int().min(1),
  status: offlineSyncStatusSchema.optional(),
  lighthousePwaScore: z.number().min(0).max(100).optional(),
});

type OfflineSyncStatus = z.infer<typeof offlineSyncStatusSchema>;
type StorageEngine = z.infer<typeof storageEngineSchema>;
type MutationAction = z.infer<typeof mutationActionSchema>;
type PendingMutation = z.infer<typeof pendingMutationSchema>;
type OfflinePwaCreateInput = z.infer<typeof offlinePwaCreateSchema>;
type OfflinePwaUpdateInput = z.infer<typeof offlinePwaUpdateSchema>;

interface MutationReconciliationResult {
  previousCursorSeq: number;
  nextCursorSeq: number;
  acceptedCount: number;
  staleSkippedCount: number;
  conflictCount: number;
  acceptedOpIds: string[];
  staleOpIds: string[];
  supersededOpIds: string[];
  effectiveOps: PendingMutation[];
  hasConflicts: boolean;
}

interface OfflinePwaPrismaDeps {
  transaction?: PrismaTransaction;
  prisma: Pick<AlcalenBatch7PrismaClient, "alcalenMobileSyncCursorF34" | "alcalenUsageLedger">;
  resolveAuth: (req: {
    headers: Record<string, string | string[] | undefined>;
    requestedTenantId?: string;
    requiredRoles?: readonly AlcalenRole[];
  }) => Promise<GuardDecision>;
  signingSecret: string;
  circuitBreaker?: TenantCircuitBreaker;
  rateLimiter?: TenantTokenBucketLimiter;
}

function reconcileOfflineMutations(
  lastSyncedSeq: number,
  pendingMutations: readonly PendingMutation[]
): MutationReconciliationResult {
  const ordered = [...pendingMutations].sort((a, b) => {
    if (a.seq !== b.seq) {
      return a.seq - b.seq;
    }
    return a.opId.localeCompare(b.opId);
  });

  const seenOpIds = new Set<string>();
  const acceptedOps: PendingMutation[] = [];
  const staleOpIds: string[] = [];
  const supersededOpIds: string[] = [];
  const latestByEntity = new Map<string, PendingMutation>();
  let nextCursorSeq = lastSyncedSeq;

  for (const op of ordered) {
    if (seenOpIds.has(op.opId)) {
      continue;
    }
    seenOpIds.add(op.opId);
    if (op.seq <= lastSyncedSeq) {
      staleOpIds.push(op.opId);
      continue;
    }
    acceptedOps.push(op);
    if (op.seq > nextCursorSeq) {
      nextCursorSeq = op.seq;
    }
    const existing = latestByEntity.get(op.entityId);
    if (existing) {
      supersededOpIds.push(existing.opId);
    }
    latestByEntity.set(op.entityId, op);
  }

  return {
    previousCursorSeq: lastSyncedSeq,
    nextCursorSeq,
    acceptedCount: acceptedOps.length,
    staleSkippedCount: staleOpIds.length,
    conflictCount: supersededOpIds.length,
    acceptedOpIds: acceptedOps.map((op) => op.opId),
    staleOpIds,
    supersededOpIds,
    effectiveOps: Array.from(latestByEntity.values()).sort((a, b) => a.seq - b.seq),
    hasConflicts: supersededOpIds.length > 0,
  };
}

function computeCursorDigest(
  tenantId: string,
  input: OfflinePwaCreateInput,
  reconciliation: MutationReconciliationResult
): string {
  const canonical = JSON.stringify({
    tenantId,
    contractVersion: CONTRACT_VERSION,
    deviceId: input.deviceId,
    storageEngine: input.storageEngine,
    previousCursorSeq: reconciliation.previousCursorSeq,
    nextCursorSeq: reconciliation.nextCursorSeq,
    acceptedOpIds: reconciliation.acceptedOpIds,
    effectiveOps: reconciliation.effectiveOps,
  });
  return createHash("sha256").update(canonical).digest("hex");
}

function computePushFingerprint(
  tenantId: string,
  input: OfflinePwaCreateInput,
  signingSecret: string
): string {
  const endpoint = input.vapidPushEndpoint ?? "none";
  return createHmac("sha256", signingSecret)
    .update(JSON.stringify([tenantId, input.deviceId, endpoint]))
    .digest("hex");
}

function buildOfflinePwaPayload(
  input: OfflinePwaCreateInput,
  tenantId: string,
  signingSecret: string,
  degraded: boolean
): Record<string, unknown> {
  const reconciliation = reconcileOfflineMutations(input.lastSyncedSeq, input.pendingMutations);
  const cursorDigest = computeCursorDigest(tenantId, input, reconciliation);
  const pushFingerprint = computePushFingerprint(tenantId, input, signingSecret);
  const slaCompliant = input.lighthousePwaScore >= SLA_TARGET_LIGHTHOUSE_SCORE;

  return {
    contractVersion: CONTRACT_VERSION,
    deviceId: input.deviceId,
    storageEngine: input.storageEngine,
    lastSyncedSeq: input.lastSyncedSeq,
    vapidPushEnabled: input.vapidPushEndpoint !== undefined,

    lighthousePwaScore: input.lighthousePwaScore,
    slaTargetLighthouseScore: SLA_TARGET_LIGHTHOUSE_SCORE,
    slaCompliant,
    cursorDigest,
    pushFingerprint,
    reconciliation,
    degradedFallback: degraded,
  };
}

function createOfflinePwaPrismaRouteHandlers(deps: OfflinePwaPrismaDeps) {
  class LifecycleRepository extends PrismaAlcalenStateRepository {
    override async createOrDeduplicate(
      params: Parameters<PrismaAlcalenStateRepository["createOrDeduplicate"]>[0]
    ) {
      const result = await super.createOrDeduplicate(params);
      if (
        result.deduplicated &&
        params.tenantId.startsWith("team-") &&
        JSON.parse(result.record.payloadJson).deviceOwner !== params.payload.deviceOwner
      )
        invalidDevice();
      return result;
    }
    override async updateWithOptimisticLock(
      params: Parameters<PrismaAlcalenStateRepository["updateWithOptimisticLock"]>[0]
    ) {
      const row = await this.findActiveById(params.tenantId, params.id);
      if (!row) return { updated: false, reason: "NOT_FOUND" } as const;
      const conflict = { updated: false, reason: "VERSION_CONFLICT" } as const;
      if (row.version !== params.expectedVersion) return conflict;
      if (params.status === "SYNCED" && params.tenantId.startsWith("team-")) return conflict;
      if (params.status === "SYNCED" && JSON.parse(row.payloadJson).reconciliation?.hasConflicts !== false)
        return conflict;
      const score = params.payload.lighthousePwaScore;
      if (typeof score === "number")
        return super.updateWithOptimisticLock({
          ...params,
          payload: { ...params.payload, slaCompliant: score >= SLA_TARGET_LIGHTHOUSE_SCORE },
        });
      return super.updateWithOptimisticLock(params);
    }
  }
  const repository = new LifecycleRepository(
    "R18-F34",
    deps.prisma.alcalenMobileSyncCursorF34,
    deps.prisma.alcalenUsageLedger
  );

  return createAlcalenFeatureRouteHandlers<OfflinePwaCreateInput, OfflinePwaUpdateInput>({
    featureId: "R18-F34",
    eventType: "com.meridian.r18.offline_first_responsive_pwa_push_alerts.v1",
    routePath: "/api/v2/alcalen/offline-first-responsive-pwa-push-alerts",
    repository,
    resolveAuth: deps.resolveAuth,
    signingSecret: deps.signingSecret,
    createSchema: offlinePwaCreateSchema,
    updateSchema: offlinePwaUpdateSchema,
    circuitBreaker: deps.circuitBreaker,
    rateLimiter: deps.rateLimiter,
    extractDag: (input) =>
      input.syncNodes && input.syncEdges ? { nodes: input.syncNodes, edges: input.syncEdges } : null,
    prepareCreate: async (input, actor, payload) => {
      if (!actor.tenantId.startsWith("team-")) return { ...payload, deliveryState: "PREVIEW" };
      const receipt = await receiveBatch(deps.transaction, actor.tenantId, actor.actorId, input);
      return { ...payload, ...receipt };
    },
    computeDomainPayload: (input, actor, degraded) => ({
      ...buildOfflinePwaPayload(input, actor.tenantId, deps.signingSecret, degraded),
      deviceOwner: actor.actorId,
    }),
  });
}

export {
  buildOfflinePwaPayload,
  CONTRACT_VERSION,
  computeCursorDigest,
  computePushFingerprint,
  createOfflinePwaPrismaRouteHandlers,
  mutationActionSchema,
  offlinePwaCreateSchema,
  offlinePwaUpdateSchema,
  offlineSyncStatusSchema,
  pendingMutationSchema,
  reconcileOfflineMutations,
  SLA_TARGET_LIGHTHOUSE_SCORE,
  storageEngineSchema,
};
export type {
  MutationAction,
  MutationReconciliationResult,
  OfflinePwaCreateInput,
  OfflinePwaPrismaDeps,
  OfflinePwaUpdateInput,
  OfflineSyncStatus,
  PendingMutation,
  StorageEngine,
};
