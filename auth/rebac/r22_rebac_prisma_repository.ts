import { createHmac } from "node:crypto";
import type { PrismaTransaction } from "@calcom/prisma";
import { z } from "zod";
import type { AlcalenRole, GuardDecision } from "../../apps/api/v2/src/modules/alcalen/alcalen-auth";
import type { AlcalenBatch2PrismaClient } from "../../apps/api/v2/src/modules/alcalen/alcalen-prisma-types";
import type {
  TenantCircuitBreaker,
  TenantTokenBucketLimiter,
} from "../../apps/api/v2/src/modules/alcalen/alcalen-resilience";
import {
  AlcalenDomainInvariantError,
  createAlcalenFeatureRouteHandlers,
  PrismaAlcalenStateRepository,
} from "../../apps/api/v2/src/modules/alcalen/alcalen-route-handler";
import { validateGrant } from "./authority";

const r22RebacCreateSchema = z.object({
  subjectType: z.enum(["user", "service_account", "team"]),
  subjectId: z.string().min(2).max(128),
  relation: z.enum(["owner", "admin", "editor", "viewer", "auditor"]),
  objectType: z.enum(["organization", "team", "event_type", "booking", "clinical_slot"]),
  objectId: z.string().min(2),
  consistencyToken: z.string().min(4).optional(),
  idempotencyKey: z.string().min(4).optional(),
  hierarchyNodes: z.array(z.string()).optional(),
  hierarchyEdges: z.array(z.object({ from: z.string(), to: z.string() })).optional(),
});

const r22RebacUpdateSchema = z
  .object({
    id: z.string().min(1),
    expectedVersion: z.number().int().min(1),
    status: z.literal("REVOKED"),
  })
  .strict();

type R22RebacCreateInput = z.infer<typeof r22RebacCreateSchema>;
type R22RebacUpdateInput = z.infer<typeof r22RebacUpdateSchema>;
type RebacRelation = R22RebacCreateInput["relation"];

interface R22RebacPrismaDeps {
  transaction?: PrismaTransaction;
  prisma: Pick<AlcalenBatch2PrismaClient, "alcalenAuthF09State" | "alcalenUsageLedger">;
  resolveAuth: (req: {
    headers: Record<string, string | string[] | undefined>;
    requestedTenantId?: string;
    requiredRoles?: readonly AlcalenRole[];
  }) => Promise<GuardDecision>;
  signingSecret: string;
  circuitBreaker?: TenantCircuitBreaker;
  rateLimiter?: TenantTokenBucketLimiter;
}

/**
 * Explicit permission matrix separating editor vs auditor privileges (principle of least privilege).
 * owner >= admin >= editor >= viewer, owner >= admin >= auditor >= viewer,
 * while editor does NOT grant auditor and auditor does NOT grant editor.
 */
const RELATION_PERMISSION_MATRIX: Record<RebacRelation, ReadonlySet<RebacRelation>> = {
  owner: new Set<RebacRelation>(["owner", "admin", "editor", "auditor", "viewer"]),
  admin: new Set<RebacRelation>(["admin", "editor", "auditor", "viewer"]),
  editor: new Set<RebacRelation>(["editor", "viewer"]),
  auditor: new Set<RebacRelation>(["auditor", "viewer"]),
  viewer: new Set<RebacRelation>(["viewer"]),
};

function evaluateRebacPermission(grantedRelation: RebacRelation, requiredRelation: RebacRelation): boolean {
  return RELATION_PERMISSION_MATRIX[grantedRelation].has(requiredRelation);
}

function grantSubject(input: R22RebacCreateInput, actorId: string) {
  return input.subjectType === "user" && input.subjectId === "me" ? actorId : input.subjectId;
}
function createR22RebacPrismaRouteHandlers(deps: R22RebacPrismaDeps) {
  class GrantRepository extends PrismaAlcalenStateRepository {
    override async createOrDeduplicate(
      params: Parameters<PrismaAlcalenStateRepository["createOrDeduplicate"]>[0]
    ) {
      const result = await super.createOrDeduplicate(params);
      if (result.deduplicated) {
        if (result.record.status === "REVOKED" || !params.prepare)
          throw new AlcalenDomainInvariantError(409, "REVOKED_GRANT", "Grant unavailable");
        const previous = JSON.parse(result.record.payloadJson);
        const current = await params.prepare();
        if (!previous.consistencyToken || previous.consistencyToken !== current.consistencyToken)
          throw new AlcalenDomainInvariantError(
            409,
            "STALE_CONSISTENCY_TOKEN",
            "Refresh permissions before retrying"
          );
      }
      return result;
    }
    override async updateWithOptimisticLock(
      params: Parameters<PrismaAlcalenStateRepository["updateWithOptimisticLock"]>[0]
    ) {
      const current = await this.findActiveById(params.tenantId, params.id);
      if (!current) return { updated: false, reason: "NOT_FOUND" } as const;
      if (current.status === "REVOKED") return { updated: false, reason: "VERSION_CONFLICT" } as const;
      return super.updateWithOptimisticLock({
        ...params,
        payload: { grantedRelations: [], consistencyToken: null, zedTokenProof: null },
      });
    }
  }
  const repository = new GrantRepository(
    "R18-F09",
    deps.prisma.alcalenAuthF09State,
    deps.prisma.alcalenUsageLedger
  );

  return createAlcalenFeatureRouteHandlers<R22RebacCreateInput, R22RebacUpdateInput>({
    featureId: "R18-F09",
    eventType: "com.meridian.r18.r22_authzed_rebac_tenant_isolation.v1",
    routePath: "/api/v2/alcalen/r22-authzed-rebac-tenant-isolation",
    repository,
    resolveAuth: deps.resolveAuth,
    signingSecret: deps.signingSecret,
    createSchema: r22RebacCreateSchema,
    updateSchema: r22RebacUpdateSchema,
    circuitBreaker: deps.circuitBreaker,
    rateLimiter: deps.rateLimiter,
    extractDag: (input) =>
      input.hierarchyNodes && input.hierarchyEdges
        ? { nodes: input.hierarchyNodes, edges: input.hierarchyEdges }
        : null,
    prepareCreate: async (input, actor, payload) => {
      if (!deps.transaction) throw Error("Relationship mutations require a transaction");
      const consistencyToken = await validateGrant(
        deps.transaction,
        actor,
        { ...input, subjectId: grantSubject(input, actor.actorId) },
        deps.signingSecret
      );
      return { ...payload, consistencyToken };
    },
    computeDomainPayload: (input, actor, degraded) => {
      const tupleString = `${actor.tenantId}:${input.objectType}:${input.objectId}#${input.relation}@${input.subjectType}:${grantSubject(input, actor.actorId)}`;
      const zedTokenProof = createHmac("sha256", deps.signingSecret)
        .update(tupleString, "utf8")
        .digest("hex");
      return {
        contractVersion: "contracts.auth.rebac.grpc.v1",
        tupleString,
        relation: input.relation,
        grantedRelations: Array.from(RELATION_PERMISSION_MATRIX[input.relation]),
        zedTokenProof,

        degradedFallback: degraded,
      };
    },
  });
}

export {
  createR22RebacPrismaRouteHandlers,
  evaluateRebacPermission,
  r22RebacCreateSchema,
  r22RebacUpdateSchema,
  RELATION_PERMISSION_MATRIX,
};
export type { R22RebacCreateInput, R22RebacPrismaDeps, R22RebacUpdateInput, RebacRelation };
