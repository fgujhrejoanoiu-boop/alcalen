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

const ALLOWED_CAPABILITIES = new Set([
  "bookings:read",
  "bookings:write",
  "calendar:read",
  "webhooks:emit",
  "ui:panel",
]);

const pluginRuntimeCreateSchema = z.object({
  extensionId: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_.-]{1,127}$/),
  versionSemver: z
    .string()
    .max(64)
    .regex(/^\d+\.\d+\.\d+(?:-[a-zA-Z0-9.-]+)?(?:\+[a-zA-Z0-9.-]+)?$/),
  hookEvent: z.enum(["booking.created", "booking.rescheduled", "booking.cancelled", "slot.evaluated"]),
  requestedCapabilities: z
    .array(z.string().regex(/^[a-z0-9][a-z0-9_:-]{1,63}$/))
    .min(1)
    .max(20)
    .refine((v) => v.length === new Set(v).size, "Duplicate capability"),
  memoryLimitMb: z.number().int().min(16).max(256).default(64),
  coldStartMs: z.number().min(0).max(500).default(11),
  idempotencyKey: z.string().min(4).optional(),
  hookNodes: z.array(z.string()).optional(),
  hookEdges: z.array(z.object({ from: z.string(), to: z.string() })).optional(),
});

const pluginRuntimeUpdateSchema = z.object({
  id: z.string().min(1),
  expectedVersion: z.number().int().min(1),
  status: z.enum(["ACTIVE", "SUSPENDED", "REVOKED", "DEGRADED_FALLBACK"]).optional(),
  coldStartMs: z.number().min(0).max(500).optional(),
});

type PluginRuntimeCreateInput = z.infer<typeof pluginRuntimeCreateSchema>;
type PluginRuntimeUpdateInput = z.infer<typeof pluginRuntimeUpdateSchema>;

interface PluginRuntimePrismaDeps {
  prisma: Pick<AlcalenBatch7PrismaClient, "alcalenInstalledExtensionF32" | "alcalenUsageLedger">;
  resolveAuth: (req: {
    headers: Record<string, string | string[] | undefined>;
    requestedTenantId?: string;
    requiredRoles?: readonly AlcalenRole[];
  }) => Promise<GuardDecision>;
  signingSecret: string;
  circuitBreaker?: TenantCircuitBreaker;
  rateLimiter?: TenantTokenBucketLimiter;
}

function evaluateCapabilityManifest(requested: readonly string[]): {
  grantedCapabilities: string[];
  deniedCapabilities: string[];
  sandboxPolicyStatus: "SANDBOX_SAFE" | "RESTRICTED_DENIED";
} {
  const uniqueRequested = Array.from(new Set(requested));
  const grantedCapabilities: string[] = [];
  const deniedCapabilities: string[] = [];
  for (const cap of uniqueRequested) {
    if (ALLOWED_CAPABILITIES.has(cap)) {
      grantedCapabilities.push(cap);
    } else {
      deniedCapabilities.push(cap);
    }
  }
  grantedCapabilities.sort();
  deniedCapabilities.sort();
  return {
    grantedCapabilities,
    deniedCapabilities,
    sandboxPolicyStatus: deniedCapabilities.length === 0 ? "SANDBOX_SAFE" : "RESTRICTED_DENIED",
  };
}

function createPluginRuntimePrismaRouteHandlers(deps: PluginRuntimePrismaDeps) {
  class LifecycleRepository extends PrismaAlcalenStateRepository {
    override async updateWithOptimisticLock(
      params: Parameters<PrismaAlcalenStateRepository["updateWithOptimisticLock"]>[0]
    ) {
      const row = await this.findActiveById(params.tenantId, params.id);
      if (!row) return { updated: false, reason: "NOT_FOUND" } as const;
      const conflict = { updated: false, reason: "VERSION_CONFLICT" } as const;
      if (row.version !== params.expectedVersion) return conflict;
      if (row.status === "REVOKED") return conflict;
      if (
        params.status === "REVOKED" ||
        params.status === "SUSPENDED" ||
        params.status === "DEGRADED_FALLBACK"
      ) {
        return super.updateWithOptimisticLock({
          ...params,
          payload: {
            hookExecutionAllowed: false,
            hookSignature: null,
            manifestDigest: null,
            grantedCapabilities: [],
            sandboxPolicyStatus: "RESTRICTED_DENIED",
          },
        });
      }
      if (row.status !== "ACTIVE" && params.status === "ACTIVE") return conflict;
      const measurement = params.payload.coldStartMs;
      if (typeof measurement === "number")
        return super.updateWithOptimisticLock({
          ...params,
          payload: { ...params.payload, slaCompliant: measurement < 20 },
        });
      return super.updateWithOptimisticLock(params);
    }
  }
  const repository = new LifecycleRepository(
    "R18-F32",
    deps.prisma.alcalenInstalledExtensionF32,
    deps.prisma.alcalenUsageLedger
  );

  return createAlcalenFeatureRouteHandlers<PluginRuntimeCreateInput, PluginRuntimeUpdateInput>({
    featureId: "R18-F32",
    eventType: "com.meridian.r18.sandboxed_plugin_marketplace_hook_runtime.v1",
    routePath: "/api/v2/alcalen/sandboxed-plugin-marketplace-hook-runtime",
    repository,
    resolveAuth: deps.resolveAuth,
    signingSecret: deps.signingSecret,
    createSchema: pluginRuntimeCreateSchema,
    updateSchema: pluginRuntimeUpdateSchema,
    circuitBreaker: deps.circuitBreaker,
    rateLimiter: deps.rateLimiter,
    extractDag: (input) =>
      input.hookNodes && input.hookEdges ? { nodes: input.hookNodes, edges: input.hookEdges } : null,
    computeDomainPayload: (input, actor, degraded) => {
      const capabilityEval = evaluateCapabilityManifest(input.requestedCapabilities);
      const hookExecutionAllowed = !degraded && capabilityEval.deniedCapabilities.length === 0;
      const manifestDigest = createHash("sha256")
        .update(
          JSON.stringify([
            actor.tenantId,
            input.extensionId,
            input.versionSemver,
            input.hookEvent,
            input.memoryLimitMb,
            capabilityEval.grantedCapabilities,
          ])
        )
        .digest("hex");
      const hookSignature = createHmac("sha256", deps.signingSecret)
        .update(`${actor.tenantId}:${input.extensionId}:${input.hookEvent}:${manifestDigest}`)
        .digest("hex");
      return {
        contractVersion: "internal.core.v1",
        extensionId: input.extensionId,
        versionSemver: input.versionSemver,
        hookEvent: input.hookEvent,
        grantedCapabilities: capabilityEval.grantedCapabilities,
        deniedCapabilities: capabilityEval.deniedCapabilities,
        sandboxPolicyStatus: capabilityEval.sandboxPolicyStatus,
        hookExecutionAllowed,
        memoryLimitMb: input.memoryLimitMb,
        coldStartMs: input.coldStartMs,
        slaTargetColdStartMs: 20,
        slaCompliant: input.coldStartMs < 20,
        manifestDigest,
        hookSignature,
        degradedFallback: degraded,
      };
    },
  });
}

export {
  createPluginRuntimePrismaRouteHandlers,
  evaluateCapabilityManifest,
  pluginRuntimeCreateSchema,
  pluginRuntimeUpdateSchema,
};
export type { PluginRuntimeCreateInput, PluginRuntimePrismaDeps, PluginRuntimeUpdateInput };
