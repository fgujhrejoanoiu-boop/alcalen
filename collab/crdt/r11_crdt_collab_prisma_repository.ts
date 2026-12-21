import { createHash } from "node:crypto";
import { z } from "zod";
import type { AlcalenRole, GuardDecision } from "../../apps/api/v2/src/modules/alcalen/alcalen-auth";
import type { AlcalenBatch5PrismaClient } from "../../apps/api/v2/src/modules/alcalen/alcalen-prisma-types";
import type {
  TenantCircuitBreaker,
  TenantTokenBucketLimiter,
} from "../../apps/api/v2/src/modules/alcalen/alcalen-resilience";
import {
  createAlcalenFeatureRouteHandlers,
  PrismaAlcalenStateRepository,
} from "../../apps/api/v2/src/modules/alcalen/alcalen-route-handler";

const r11CrdtCollabCreateSchema = z.object({
  roomId: z.string().min(2).max(128),
  localStateVector: z
    .record(
      z
        .string()
        .trim()
        .min(1)
        .max(128)
        .refine((k) => !Object.getOwnPropertyDescriptor(Object.prototype, k)),
      z.number().int().min(0).max(4294967295)
    )
    .refine((v) => Object.keys(v).length <= 2048, "Vector too large"),
  remoteStateVector: z
    .record(
      z
        .string()
        .trim()
        .min(1)
        .max(128)
        .refine((k) => !Object.getOwnPropertyDescriptor(Object.prototype, k)),
      z.number().int().min(0).max(4294967295)
    )
    .refine((v) => Object.keys(v).length <= 2048, "Vector too large"),
  activeEditors: z
    .array(z.string().trim().min(1))
    .min(1)
    .max(25)
    .refine((v) => new Set(v).size === v.length, "Duplicate editor"),
  propagationLatencyMs: z.number().min(0).max(5000).default(18),
  idempotencyKey: z.string().min(4).optional(),
  syncNodes: z.array(z.string()).optional(),
  syncEdges: z.array(z.object({ from: z.string(), to: z.string() })).optional(),
});

const r11CrdtCollabUpdateSchema = z.object({
  id: z.string().min(1),
  expectedVersion: z.number().int().min(1),
  status: z.enum(["ACTIVE", "COMPACTING", "CLOSED", "DEGRADED_FALLBACK"]).optional(),
  propagationLatencyMs: z.number().min(0).max(5000).optional(),
});

type R11CrdtCollabCreateInput = z.infer<typeof r11CrdtCollabCreateSchema>;
type R11CrdtCollabUpdateInput = z.infer<typeof r11CrdtCollabUpdateSchema>;

interface R11CrdtCollabPrismaDeps {
  prisma: Pick<AlcalenBatch5PrismaClient, "alcalenCollabCrdtSnapshotF22" | "alcalenUsageLedger">;
  resolveAuth: (req: {
    headers: Record<string, string | string[] | undefined>;
    requestedTenantId?: string;
    requiredRoles?: readonly AlcalenRole[];
  }) => Promise<GuardDecision>;
  signingSecret: string;
  circuitBreaker?: TenantCircuitBreaker;
  rateLimiter?: TenantTokenBucketLimiter;
}

function mergeStateVectors(
  localVec: Record<string, number>,
  remoteVec: Record<string, number>
): { mergedVector: Record<string, number>; deltaOperations: number } {
  const mergedVector: Record<string, number> = {};
  const allKeys = new Set([...Object.keys(localVec), ...Object.keys(remoteVec)]);
  let deltaOperations = 0;
  for (const key of Array.from(allKeys).sort()) {
    const l = Object.getOwnPropertyDescriptor(localVec, key)?.value ?? 0;
    const r = Object.getOwnPropertyDescriptor(remoteVec, key)?.value ?? 0;
    mergedVector[key] = Math.max(l, r);
    deltaOperations += Math.abs(l - r);
  }
  return { mergedVector, deltaOperations };
}

function createR11CrdtCollabPrismaRouteHandlers(deps: R11CrdtCollabPrismaDeps) {
  class LifecycleRepository extends PrismaAlcalenStateRepository {
    override async updateWithOptimisticLock(
      params: Parameters<PrismaAlcalenStateRepository["updateWithOptimisticLock"]>[0]
    ) {
      const row = await this.findActiveById(params.tenantId, params.id);
      if (!row) return { updated: false, reason: "NOT_FOUND" } as const;
      const conflict = { updated: false, reason: "VERSION_CONFLICT" } as const;
      if (row.version !== params.expectedVersion) return conflict;
      if (row.status === "CLOSED") return conflict;
      const measurement = params.payload.propagationLatencyMs;
      if (params.status === "CLOSED")
        return super.updateWithOptimisticLock({
          ...params,
          payload: { activeEditorCount: 0, activeEditors: [] },
        });
      if (typeof measurement === "number")
        return super.updateWithOptimisticLock({
          ...params,
          payload: { ...params.payload, slaCompliant: measurement <= 40 },
        });
      return super.updateWithOptimisticLock(params);
    }
  }
  const repository = new LifecycleRepository(
    "R18-F22",
    deps.prisma.alcalenCollabCrdtSnapshotF22,
    deps.prisma.alcalenUsageLedger
  );

  return createAlcalenFeatureRouteHandlers<R11CrdtCollabCreateInput, R11CrdtCollabUpdateInput>({
    featureId: "R18-F22",
    eventType: "com.meridian.r18.r11_crdt_multiplayer_co_editing_presence.v1",
    routePath: "/api/v2/alcalen/r11-crdt-multiplayer-co-editing-presence",
    repository,
    resolveAuth: deps.resolveAuth,
    signingSecret: deps.signingSecret,
    createSchema: r11CrdtCollabCreateSchema,
    updateSchema: r11CrdtCollabUpdateSchema,
    circuitBreaker: deps.circuitBreaker,
    rateLimiter: deps.rateLimiter,
    extractDag: (input) =>
      input.syncNodes && input.syncEdges ? { nodes: input.syncNodes, edges: input.syncEdges } : null,
    computeDomainPayload: (input, actor, degraded) => {
      const { mergedVector, deltaOperations } = mergeStateVectors(
        input.localStateVector,
        input.remoteStateVector
      );
      const snapshotDigest = createHash("sha256")
        .update(`${actor.tenantId}:${input.roomId}:${JSON.stringify(mergedVector)}`)
        .digest("hex");
      return {
        contractVersion: "contracts.collab.yjs.ws.v1",
        roomId: input.roomId,
        mergedStateVector: mergedVector,
        deltaOperations,
        activeEditorCount: input.activeEditors.length,
        activeEditors: input.activeEditors,
        propagationLatencyMs: input.propagationLatencyMs,
        slaTargetP95Ms: 40,
        slaCompliant: input.propagationLatencyMs <= 40,
        snapshotDigest,
        degradedFallback: degraded,
      };
    },
  });
}

export {
  createR11CrdtCollabPrismaRouteHandlers,
  mergeStateVectors,
  r11CrdtCollabCreateSchema,
  r11CrdtCollabUpdateSchema,
};
export type { R11CrdtCollabCreateInput, R11CrdtCollabPrismaDeps, R11CrdtCollabUpdateInput };
