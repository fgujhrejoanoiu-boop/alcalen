import { createHash, createHmac } from "node:crypto";
import { z } from "zod";
import type { AlcalenRole, GuardDecision } from "../../apps/api/v2/src/modules/alcalen/alcalen-auth";
import type { AlcalenBatch13PrismaClient } from "../../apps/api/v2/src/modules/alcalen/alcalen-prisma-types";
import type {
  TenantCircuitBreaker,
  TenantTokenBucketLimiter,
} from "../../apps/api/v2/src/modules/alcalen/alcalen-resilience";
import {
  createAlcalenFeatureRouteHandlers,
  PrismaAlcalenStateRepository,
} from "../../apps/api/v2/src/modules/alcalen/alcalen-route-handler";

const rebacSubteamHierarchyCreateSchema = z
  .object({
    orgId: z.string().min(2).max(128),
    parentTeamId: z.string().trim().min(2).max(128),
    subteamId: z.string().trim().min(2).max(128),
    subteamSlug: z
      .string()
      .min(2)
      .max(96)
      .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/),
    inheritedRoles: z
      .array(z.enum(["owner", "admin", "operator", "member", "auditor"]))
      .min(1)
      .max(5),
    delegatedAdminUserIds: z
      .array(z.string().trim().min(2).max(128))
      .max(50)
      .refine((v) => v.length === new Set(v).size, "Duplicate delegate")
      .default([]),
    strictIsolation: z.literal(true).default(true),
    zedToken: z.string().min(6).max(256),
    idempotencyKey: z.string().min(4).optional(),
    orgNodes: z.array(z.string()).optional(),
    orgEdges: z.array(z.object({ from: z.string(), to: z.string() })).optional(),
  })
  .refine((v) => v.parentTeamId !== v.subteamId, "Subteam cannot be its own parent");
const rebacSubteamHierarchyUpdateSchema = z.object({
  id: z.string().min(1),
  expectedVersion: z.number().int().min(1),
  status: z.enum(["ACTIVE", "FROZEN", "ARCHIVED", "DEGRADED_FALLBACK"]).optional(),
  strictIsolation: z.literal(true).optional(),
});

type RebacSubteamHierarchyCreateInput = z.infer<typeof rebacSubteamHierarchyCreateSchema>;
type RebacSubteamHierarchyUpdateInput = z.infer<typeof rebacSubteamHierarchyUpdateSchema>;

interface RebacSubteamHierarchyPrismaDeps {
  prisma: Pick<AlcalenBatch13PrismaClient, "alcalenRebacSubteamHierarchyF62" | "alcalenUsageLedger">;
  resolveAuth: (req: {
    headers: Record<string, string | string[] | undefined>;
    requestedTenantId?: string;
    requiredRoles?: readonly AlcalenRole[];
  }) => Promise<GuardDecision>;
  signingSecret: string;
  circuitBreaker?: TenantCircuitBreaker;
  rateLimiter?: TenantTokenBucketLimiter;
}

interface SubteamHierarchyEvaluation {
  selfParentRejected: boolean;
  effectivePermissionCount: number;
  hierarchyTupleDigest: string;
  zedProofSignature: string;
}

function evaluateRebacSubteamHierarchy(
  tenantId: string,
  input: RebacSubteamHierarchyCreateInput,
  signingSecret: string
): SubteamHierarchyEvaluation {
  const selfParentRejected = input.parentTeamId === input.subteamId;
  const effectivePermissionCount = input.inheritedRoles.length + input.delegatedAdminUserIds.length;
  const canonical = `${tenantId}|${input.orgId}|${input.parentTeamId}|${input.subteamId}|${input.inheritedRoles.join(",")}|${input.zedToken}`;
  const hierarchyTupleDigest = createHash("sha256").update(canonical).digest("hex");
  const zedProofSignature = createHmac("sha256", signingSecret).update(hierarchyTupleDigest).digest("hex");

  return {
    selfParentRejected,
    effectivePermissionCount,
    hierarchyTupleDigest,
    zedProofSignature,
  };
}

function buildRebacSubteamPayload(
  input: RebacSubteamHierarchyCreateInput,
  tenantId: string,
  signingSecret: string,
  degraded: boolean
): Record<string, unknown> {
  const evaluation = evaluateRebacSubteamHierarchy(tenantId, input, signingSecret);
  return {
    contractVersion: "internal.core.v1",
    featureId: "R18-F62",
    orgId: input.orgId,
    parentTeamId: input.parentTeamId,
    subteamId: input.subteamId,
    subteamSlug: input.subteamSlug,
    inheritedRoles: input.inheritedRoles,
    delegatedAdminCount: input.delegatedAdminUserIds.length,
    strictIsolation: input.strictIsolation,
    selfParentRejected: evaluation.selfParentRejected,
    effectivePermissionCount: evaluation.effectivePermissionCount,
    hierarchyTupleDigest: evaluation.hierarchyTupleDigest,
    zedProofSignature: evaluation.zedProofSignature,
    degradedFallback: degraded,
  };
}

function createRebacSubteamHierarchyPrismaRouteHandlers(deps: RebacSubteamHierarchyPrismaDeps) {
  class LifecycleRepository extends PrismaAlcalenStateRepository {
    override async updateWithOptimisticLock(
      params: Parameters<PrismaAlcalenStateRepository["updateWithOptimisticLock"]>[0]
    ) {
      const row = await this.findActiveById(params.tenantId, params.id);
      if (!row) return { updated: false, reason: "NOT_FOUND" } as const;
      const conflict = { updated: false, reason: "VERSION_CONFLICT" } as const;
      if (row.version !== params.expectedVersion) return conflict;
      if (row.status === "ARCHIVED" || (row.status === "FROZEN" && params.status !== "ARCHIVED"))
        return conflict;
      if (params.status === "FROZEN" || params.status === "ARCHIVED" || params.status === "DEGRADED_FALLBACK")
        return super.updateWithOptimisticLock({
          ...params,
          payload: {
            strictIsolation: true,
            inheritedRoles: [],
            delegatedAdminCount: 0,
            effectivePermissionCount: 0,
            hierarchyTupleDigest: null,
            zedProofSignature: null,
          },
        });
      if (row.status === "DEGRADED_FALLBACK" && params.status === "ACTIVE") return conflict;
      return super.updateWithOptimisticLock(params);
    }
  }
  const repository = new LifecycleRepository(
    "R18-F62",
    deps.prisma.alcalenRebacSubteamHierarchyF62,
    deps.prisma.alcalenUsageLedger
  );

  return createAlcalenFeatureRouteHandlers({
    featureId: "R18-F62",
    eventType: "com.meridian.r18.r22_rebac_subteams_org_hierarchy.v1",
    routePath: "/api/v2/alcalen/r22-rebac-sub-teams-org-hierarchy",
    repository,
    resolveAuth: deps.resolveAuth,
    signingSecret: deps.signingSecret,
    createSchema: rebacSubteamHierarchyCreateSchema,
    updateSchema: rebacSubteamHierarchyUpdateSchema,
    circuitBreaker: deps.circuitBreaker,
    rateLimiter: deps.rateLimiter,
    extractDag: (input) =>
      input.orgNodes && input.orgEdges ? { nodes: input.orgNodes, edges: input.orgEdges } : null,
    computeDomainPayload: (input, actor, degraded) =>
      buildRebacSubteamPayload(input, actor.tenantId, deps.signingSecret, degraded),
  });
}

export {
  createRebacSubteamHierarchyPrismaRouteHandlers,
  evaluateRebacSubteamHierarchy,
  rebacSubteamHierarchyCreateSchema,
  rebacSubteamHierarchyUpdateSchema,
};
export type {
  RebacSubteamHierarchyCreateInput,
  RebacSubteamHierarchyPrismaDeps,
  RebacSubteamHierarchyUpdateInput,
  SubteamHierarchyEvaluation,
};
