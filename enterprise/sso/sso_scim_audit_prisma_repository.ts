import { createHash, createHmac } from "node:crypto";
import { z } from "zod";
import type { AlcalenRole, GuardDecision } from "../../apps/api/v2/src/modules/alcalen/alcalen-auth";
import type { AlcalenBatch6PrismaClient } from "../../apps/api/v2/src/modules/alcalen/alcalen-prisma-types";
import {
  isHttpsSafeUrl,
  type TenantCircuitBreaker,
  type TenantTokenBucketLimiter,
} from "../../apps/api/v2/src/modules/alcalen/alcalen-resilience";
import {
  createAlcalenFeatureRouteHandlers,
  PrismaAlcalenStateRepository,
} from "../../apps/api/v2/src/modules/alcalen/alcalen-route-handler";

const scimGroupMappingSchema = z.object({
  externalGroupId: z.string().trim().min(1).max(128),
  rebacRelation: z.enum(["owner", "admin", "member", "auditor"]),
  memberIds: z
    .array(z.string().trim().min(1).max(128))
    .min(1)
    .max(200)
    .refine((v) => new Set(v).size === v.length, "Duplicate SCIM member"),
});

const ssoScimAuditCreateSchema = z.object({
  protocol: z.enum(["saml2", "oidc"]),
  issuerUrl: z
    .string()
    .url()
    .max(256)
    .refine((u) => isHttpsSafeUrl(u) && !u.includes("#"), "issuerUrl must use https://"),
  scimDirectoryId: z.string().min(2).max(128),
  groupMappings: z
    .array(scimGroupMappingSchema)
    .min(1)
    .max(50)
    .refine((v) => new Set(v.map((x) => x.externalGroupId)).size === v.length, "Ambiguous group mapping"),
  previousAuditHash: z
    .string()
    .regex(/^[a-f0-9]{64}$/i)
    .default("0".repeat(64)),
  propagationLatencyMs: z.number().min(0).max(2000).default(19),
  idempotencyKey: z.string().min(4).optional(),
  syncNodes: z.array(z.string()).optional(),
  syncEdges: z.array(z.object({ from: z.string(), to: z.string() })).optional(),
});

const ssoScimAuditUpdateSchema = z.object({
  id: z.string().min(1),
  expectedVersion: z.number().int().min(1),
  status: z.enum(["ACTIVE", "REVOKED", "DEGRADED_FALLBACK"]).optional(),
  propagationLatencyMs: z.number().min(0).max(2000).optional(),
});

type SsoScimAuditCreateInput = z.infer<typeof ssoScimAuditCreateSchema>;
type SsoScimAuditUpdateInput = z.infer<typeof ssoScimAuditUpdateSchema>;

interface SsoScimAuditPrismaDeps {
  prisma: Pick<AlcalenBatch6PrismaClient, "alcalenEnterpriseScimSyncF27" | "alcalenUsageLedger">;
  resolveAuth: (req: {
    headers: Record<string, string | string[] | undefined>;
    requestedTenantId?: string;
    requiredRoles?: readonly AlcalenRole[];
  }) => Promise<GuardDecision>;
  signingSecret: string;
  circuitBreaker?: TenantCircuitBreaker;
  rateLimiter?: TenantTokenBucketLimiter;
}

function mapScimGroupsToRebacTuples(
  tenantId: string,
  groupMappings: readonly z.infer<typeof scimGroupMappingSchema>[]
): { tuples: string[]; totalAssignments: number } {
  const uniqueTuples = new Set<string>();
  for (const group of groupMappings) {
    for (const memberId of group.memberIds) {
      uniqueTuples.add(`tenant:${tenantId}#${group.rebacRelation}@user:${memberId}`);
    }
  }
  const tuples = Array.from(uniqueTuples).sort();
  return { tuples, totalAssignments: tuples.length };
}

function createSsoScimAuditPrismaRouteHandlers(deps: SsoScimAuditPrismaDeps) {
  class LifecycleRepository extends PrismaAlcalenStateRepository {
    override async updateWithOptimisticLock(
      params: Parameters<PrismaAlcalenStateRepository["updateWithOptimisticLock"]>[0]
    ) {
      const row = await this.findActiveById(params.tenantId, params.id);
      if (!row) return { updated: false, reason: "NOT_FOUND" } as const;
      const conflict = { updated: false, reason: "VERSION_CONFLICT" } as const;
      if (row.version !== params.expectedVersion) return conflict;
      if (row.status === "REVOKED") return conflict;
      const measurement = params.payload.propagationLatencyMs;
      if (params.status === "REVOKED")
        return super.updateWithOptimisticLock({
          ...params,
          payload: { rebacTupleCount: 0, rebacTuples: [], issuerAttestation: null },
        });
      if (typeof measurement === "number")
        return super.updateWithOptimisticLock({
          ...params,
          payload: { ...params.payload, slaCompliant: measurement < 50 },
        });
      return super.updateWithOptimisticLock(params);
    }
  }
  const repository = new LifecycleRepository(
    "R18-F27",
    deps.prisma.alcalenEnterpriseScimSyncF27,
    deps.prisma.alcalenUsageLedger
  );

  return createAlcalenFeatureRouteHandlers<SsoScimAuditCreateInput, SsoScimAuditUpdateInput>({
    featureId: "R18-F27",
    eventType: "com.meridian.r18.sso_saml_oidc_scim_immutable_audit_log.v1",
    routePath: "/api/v2/alcalen/sso-saml-oidc-scim-immutable-audit-log",
    repository,
    resolveAuth: deps.resolveAuth,
    signingSecret: deps.signingSecret,
    createSchema: ssoScimAuditCreateSchema,
    updateSchema: ssoScimAuditUpdateSchema,
    circuitBreaker: deps.circuitBreaker,
    rateLimiter: deps.rateLimiter,
    extractDag: (input) =>
      input.syncNodes && input.syncEdges ? { nodes: input.syncNodes, edges: input.syncEdges } : null,
    computeDomainPayload: (input, actor, degraded) => {
      const { tuples, totalAssignments } = mapScimGroupsToRebacTuples(actor.tenantId, input.groupMappings);
      const tupleDigest = createHash("sha256").update(tuples.join("|")).digest("hex");
      const immutableAuditHash = createHash("sha256")
        .update(
          `${input.previousAuditHash}:${actor.tenantId}:${input.protocol}:${input.scimDirectoryId}:${tupleDigest}`
        )
        .digest("hex");
      const issuerAttestation = createHmac("sha256", deps.signingSecret)
        .update(`${actor.tenantId}:${input.protocol}:${input.issuerUrl}`)
        .digest("hex");
      return {
        contractVersion: "contracts.auth.rebac.grpc.v1",
        protocol: input.protocol,
        issuerUrl: input.issuerUrl,
        scimDirectoryId: input.scimDirectoryId,
        rebacTupleCount: totalAssignments,
        rebacTuples: tuples,
        tupleDigest,
        previousAuditHash: input.previousAuditHash,
        immutableAuditHash,
        issuerAttestation,
        propagationLatencyMs: input.propagationLatencyMs,
        slaTargetPropagationMs: 50,
        slaCompliant: input.propagationLatencyMs < 50,
        degradedFallback: degraded,
      };
    },
  });
}

export {
  createSsoScimAuditPrismaRouteHandlers,
  mapScimGroupsToRebacTuples,
  ssoScimAuditCreateSchema,
  ssoScimAuditUpdateSchema,
};
export type { SsoScimAuditCreateInput, SsoScimAuditPrismaDeps, SsoScimAuditUpdateInput };
