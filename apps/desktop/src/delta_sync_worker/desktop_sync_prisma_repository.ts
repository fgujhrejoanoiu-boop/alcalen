import { createHmac } from "node:crypto";
import { z } from "zod";
import type { AlcalenRole, GuardDecision } from "../../../api/v2/src/modules/alcalen/alcalen-auth";
import type { AlcalenBatch8PrismaClient } from "../../../api/v2/src/modules/alcalen/alcalen-prisma-types";
import type {
  TenantCircuitBreaker,
  TenantTokenBucketLimiter,
} from "../../../api/v2/src/modules/alcalen/alcalen-resilience";
import {
  createAlcalenFeatureRouteHandlers,
  PrismaAlcalenStateRepository,
} from "../../../api/v2/src/modules/alcalen/alcalen-route-handler";

const CONTRACT_VERSION = "contracts.desktop.shell.v1";
const SLA_MAX_COLD_LAUNCH_MS = 1500;
const SLA_MAX_IDLE_RAM_MB = 180;

const desktopSyncStatusSchema = z.enum(["ACTIVE", "SYNCED", "AIR_GAPPED", "DEGRADED_FALLBACK"]);

const platformOsSchema = z.enum(["windows", "macos", "linux"]);

const keychainProviderSchema = z.enum(["apple_keychain", "windows_credential_manager", "libsecret"]);

const desktopOpKindSchema = z.enum(["booking_upsert", "availability_update"]);

const desktopPendingOpSchema = z.object({
  opId: z.string().min(1),
  seq: z.number().int().safe().min(0),
  kind: desktopOpKindSchema,
});

const desktopSyncCreateSchema = z
  .object({
    deviceId: z.string().min(1),
    platformOs: platformOsSchema,
    airGappedMode: z.boolean().default(false),
    keychainProvider: keychainProviderSchema,
    lastSeq: z.number().int().safe().min(0),
    pendingOps: z.array(desktopPendingOpSchema).max(1000).default([]),
    coldLaunchMs: z.number().min(0).default(640),
    idleRamMb: z.number().min(0).default(118),
    idempotencyKey: z.string().min(4).optional(),
    syncNodes: z.array(z.string()).optional(),
    syncEdges: z.array(z.object({ from: z.string(), to: z.string() })).optional(),
  })
  .refine((v) => {
    const store = { macos: "apple_keychain", windows: "windows_credential_manager", linux: "libsecret" }[
      v.platformOs
    ];
    if (store !== v.keychainProvider) return false;
    let next = v.lastSeq;
    const seen = new Map<string, string>();
    for (const op of v.pendingOps.slice().sort((a, b) => a.seq - b.seq)) {
      const signature = JSON.stringify([op.kind, op.seq]);
      if (seen.has(op.opId)) {
        if (seen.get(op.opId) !== signature) return false;
        continue;
      }
      seen.set(op.opId, signature);
      if (op.seq <= v.lastSeq) continue;
      if (op.seq !== next + 1) return false;
      next = op.seq;
    }
    return true;
  }, "Invalid platform keychain or discontinuous delta sequence");
const desktopSyncUpdateSchema = z.object({
  id: z.string().min(1),
  expectedVersion: z.number().int().min(1),
  status: z.enum(["ACTIVE", "DEGRADED_FALLBACK"]).optional(),
  coldLaunchMs: z.number().min(0).optional(),
  idleRamMb: z.number().min(0).optional(),
});

type DesktopSyncStatus = z.infer<typeof desktopSyncStatusSchema>;
type PlatformOs = z.infer<typeof platformOsSchema>;
type KeychainProvider = z.infer<typeof keychainProviderSchema>;
type DesktopOpKind = z.infer<typeof desktopOpKindSchema>;
type DesktopPendingOp = z.infer<typeof desktopPendingOpSchema>;
type DesktopSyncCreateInput = z.infer<typeof desktopSyncCreateSchema>;
type DesktopSyncUpdateInput = z.infer<typeof desktopSyncUpdateSchema>;

interface DesktopDeltaReconciliationResult {
  previousSeq: number;
  nextSeq: number;
  acceptedCount: number;
  staleSkippedCount: number;
  acceptedOpIds: string[];
  staleOpIds: string[];
  effectiveOps: DesktopPendingOp[];
}

interface DesktopSyncPrismaDeps {
  prisma: Pick<AlcalenBatch8PrismaClient, "alcalenDesktopSyncStateF39" | "alcalenUsageLedger">;
  resolveAuth: (req: {
    headers: Record<string, string | string[] | undefined>;
    requestedTenantId?: string;
    requiredRoles?: readonly AlcalenRole[];
  }) => Promise<GuardDecision>;
  signingSecret: string;
  circuitBreaker?: TenantCircuitBreaker;
  rateLimiter?: TenantTokenBucketLimiter;
}

function reconcileDesktopDeltaOps(
  lastSeq: number,
  pendingOps: readonly DesktopPendingOp[]
): DesktopDeltaReconciliationResult {
  const ordered = [...pendingOps].sort((a, b) => {
    if (a.seq !== b.seq) {
      return a.seq - b.seq;
    }
    return a.opId.localeCompare(b.opId);
  });

  const seenOpIds = new Set<string>();
  const acceptedOps: DesktopPendingOp[] = [];
  const staleOpIds: string[] = [];
  let nextSeq = lastSeq;

  for (const op of ordered) {
    if (seenOpIds.has(op.opId)) {
      continue;
    }
    seenOpIds.add(op.opId);
    if (op.seq <= lastSeq) {
      staleOpIds.push(op.opId);
      continue;
    }
    acceptedOps.push(op);
    if (op.seq > nextSeq) {
      nextSeq = op.seq;
    }
  }

  return {
    previousSeq: lastSeq,
    nextSeq,
    acceptedCount: acceptedOps.length,
    staleSkippedCount: staleOpIds.length,
    acceptedOpIds: acceptedOps.map((op) => op.opId),
    staleOpIds,
    effectiveOps: acceptedOps,
  };
}

function computeSqlcipherDeltaDigest(
  tenantId: string,
  input: DesktopSyncCreateInput,
  reconciliation: DesktopDeltaReconciliationResult,
  signingSecret: string
): string {
  const canonical = JSON.stringify({
    tenantId,
    contractVersion: CONTRACT_VERSION,
    deviceId: input.deviceId,
    platformOs: input.platformOs,
    airGappedMode: input.airGappedMode,
    keychainProvider: input.keychainProvider,
    previousSeq: reconciliation.previousSeq,
    nextSeq: reconciliation.nextSeq,
    acceptedOpIds: reconciliation.acceptedOpIds,
    effectiveOps: reconciliation.effectiveOps,
  });
  return createHmac("sha256", signingSecret).update(canonical).digest("hex");
}

function buildDesktopSyncPayload(
  input: DesktopSyncCreateInput,
  tenantId: string,
  signingSecret: string,
  degraded: boolean
): Record<string, unknown> {
  const reconciliation = reconcileDesktopDeltaOps(input.lastSeq, input.pendingOps);
  const sqlcipherDeltaDigest = computeSqlcipherDeltaDigest(tenantId, input, reconciliation, signingSecret);
  const slaCompliant = input.coldLaunchMs < SLA_MAX_COLD_LAUNCH_MS && input.idleRamMb < SLA_MAX_IDLE_RAM_MB;

  return {
    contractVersion: CONTRACT_VERSION,
    deviceId: input.deviceId,
    platformOs: input.platformOs,
    airGappedMode: input.airGappedMode,
    keychainProvider: input.keychainProvider,
    lastSeq: input.lastSeq,
    coldLaunchMs: input.coldLaunchMs,
    idleRamMb: input.idleRamMb,
    slaMaxColdLaunchMs: SLA_MAX_COLD_LAUNCH_MS,
    slaMaxIdleRamMb: SLA_MAX_IDLE_RAM_MB,
    slaCompliant,
    sqlcipherDeltaDigest,
    reconciliation,
    degradedFallback: degraded,
  };
}

function createDesktopSyncPrismaRouteHandlers(deps: DesktopSyncPrismaDeps) {
  class LifecycleRepository extends PrismaAlcalenStateRepository {
    override async updateWithOptimisticLock(
      params: Parameters<PrismaAlcalenStateRepository["updateWithOptimisticLock"]>[0]
    ) {
      const row = await this.findActiveById(params.tenantId, params.id);
      if (!row) return { updated: false, reason: "NOT_FOUND" } as const;
      const conflict = { updated: false, reason: "VERSION_CONFLICT" } as const;
      if (row.version !== params.expectedVersion) return conflict;
      const value = { ...JSON.parse(row.payloadJson), ...params.payload };
      return super.updateWithOptimisticLock({
        ...params,
        payload: {
          ...params.payload,
          slaCompliant: value.coldLaunchMs < SLA_MAX_COLD_LAUNCH_MS && value.idleRamMb < SLA_MAX_IDLE_RAM_MB,
        },
      });
    }
  }
  const repository = new LifecycleRepository(
    "R18-F39",
    deps.prisma.alcalenDesktopSyncStateF39,
    deps.prisma.alcalenUsageLedger
  );

  return createAlcalenFeatureRouteHandlers<DesktopSyncCreateInput, DesktopSyncUpdateInput>({
    featureId: "R18-F39",
    eventType: "com.meridian.r18.standalone_desktop_application.v1",
    routePath: "/api/v2/alcalen/standalone-desktop-application",
    repository,
    resolveAuth: deps.resolveAuth,
    signingSecret: deps.signingSecret,
    createSchema: desktopSyncCreateSchema,
    updateSchema: desktopSyncUpdateSchema,
    circuitBreaker: deps.circuitBreaker,
    rateLimiter: deps.rateLimiter,
    extractDag: (input) =>
      input.syncNodes && input.syncEdges ? { nodes: input.syncNodes, edges: input.syncEdges } : null,
    computeDomainPayload: (input, actor, degraded) =>
      buildDesktopSyncPayload(input, actor.tenantId, deps.signingSecret, degraded),
  });
}

export {
  buildDesktopSyncPayload,
  CONTRACT_VERSION,
  computeSqlcipherDeltaDigest,
  createDesktopSyncPrismaRouteHandlers,
  desktopOpKindSchema,
  desktopPendingOpSchema,
  desktopSyncCreateSchema,
  desktopSyncStatusSchema,
  desktopSyncUpdateSchema,
  keychainProviderSchema,
  platformOsSchema,
  reconcileDesktopDeltaOps,
  SLA_MAX_COLD_LAUNCH_MS,
  SLA_MAX_IDLE_RAM_MB,
};
export type {
  DesktopDeltaReconciliationResult,
  DesktopOpKind,
  DesktopPendingOp,
  DesktopSyncCreateInput,
  DesktopSyncPrismaDeps,
  DesktopSyncStatus,
  DesktopSyncUpdateInput,
  KeychainProvider,
  PlatformOs,
};
