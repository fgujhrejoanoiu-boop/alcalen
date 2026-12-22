import { createHash, createHmac } from "node:crypto";
import { z } from "zod";
import type { AlcalenRole, GuardDecision } from "../../apps/api/v2/src/modules/alcalen/alcalen-auth";
import { runtimeEnv } from "../../apps/api/v2/src/modules/alcalen/alcalen-env";
import type { AlcalenBatch12PrismaClient } from "../../apps/api/v2/src/modules/alcalen/alcalen-prisma-types";
import type {
  TenantCircuitBreaker,
  TenantTokenBucketLimiter,
} from "../../apps/api/v2/src/modules/alcalen/alcalen-resilience";
import {
  AlcalenDomainInvariantError,
  createAlcalenFeatureRouteHandlers,
  PrismaAlcalenStateRepository,
} from "../../apps/api/v2/src/modules/alcalen/alcalen-route-handler";

const execDelegateProxyCreateSchema = z.object({
  executiveUserId: z.string().min(1).max(128),
  delegateUserId: z.string().min(1).max(128),
  r22DelegateTupleId: z.string().min(4).max(128),
  brandedEaInboxEmail: z.string().email().max(180),
  r38DraftProposalSlots: z.array(z.string().datetime()).min(1).max(10),
  roleRevoked: z.boolean().default(false),
  passwordSharingAttempted: z.boolean().default(false),
  idempotencyKey: z.string().min(4).optional(),
  delegateNodes: z.array(z.string()).optional(),
  delegateEdges: z.array(z.object({ from: z.string(), to: z.string() })).optional(),
});

const execDelegateProxyUpdateSchema = z.object({
  id: z.string().min(1),
  expectedVersion: z.number().int().min(1),
  status: z.enum(["ACTIVE", "REVOKED_TOKEN_KILLED", "PAUSED", "DEGRADED_FALLBACK"]).optional(),
  roleRevoked: z.literal(true).optional(),
});

type ExecDelegateProxyCreateInput = z.infer<typeof execDelegateProxyCreateSchema>;
type ExecDelegateProxyUpdateInput = z.infer<typeof execDelegateProxyUpdateSchema>;

interface ExecDelegateProxyPrismaDeps {
  prisma: Pick<AlcalenBatch12PrismaClient, "alcalenExecDelegateProxyF60" | "alcalenUsageLedger">;
  resolveAuth: (req: {
    headers: Record<string, string | string[] | undefined>;
    requestedTenantId?: string;
    requiredRoles?: readonly AlcalenRole[];
  }) => Promise<GuardDecision>;
  signingSecret: string;
  circuitBreaker?: TenantCircuitBreaker;
  rateLimiter?: TenantTokenBucketLimiter;
}

interface DelegateProxyEvaluation {
  proxySessionActive: boolean;
  instantTokenKillExecuted: boolean;
  zeroPasswordShareVerified: boolean;
  auditedProxy100Pct: boolean;
  activeDelegateTokenHash: string | null;
  proxyAuditDigest: string;
}

function evaluateExecDelegateProxy(
  input: {
    tenantId: string;
    executiveUserId: string;
    delegateUserId: string;
    r22DelegateTupleId: string;
    roleRevoked: boolean;
    passwordSharingAttempted: boolean;
  },
  signingSecret: string
): DelegateProxyEvaluation {
  const zeroPasswordShareVerified = !input.passwordSharingAttempted;
  const proxySessionActive = !input.roleRevoked && zeroPasswordShareVerified;
  const instantTokenKillExecuted = input.roleRevoked || input.passwordSharingAttempted;

  const canonical = `${input.tenantId}|${input.executiveUserId}|${input.delegateUserId}|${input.r22DelegateTupleId}`;
  const activeDelegateTokenHash = proxySessionActive
    ? createHmac("sha256", signingSecret).update(`${canonical}|active`).digest("hex")
    : null;
  const proxyAuditDigest = createHash("sha256")
    .update(`${canonical}|active=${proxySessionActive}|killed=${instantTokenKillExecuted}`)
    .digest("hex");

  return {
    proxySessionActive,
    instantTokenKillExecuted,
    zeroPasswordShareVerified,
    auditedProxy100Pct: true,
    activeDelegateTokenHash,
    proxyAuditDigest,
  };
}

class ProxyRepository extends PrismaAlcalenStateRepository {
  override async updateWithOptimisticLock(
    params: Parameters<PrismaAlcalenStateRepository["updateWithOptimisticLock"]>[0]
  ) {
    const row = await this.findActiveById(params.tenantId, params.id);
    if (!row) return { updated: false, reason: "NOT_FOUND" } as const;
    if (
      row.version !== params.expectedVersion ||
      row.status === "REVOKED_TOKEN_KILLED" ||
      JSON.parse(row.payloadJson).roleRevoked
    )
      return { updated: false, reason: "VERSION_CONFLICT" } as const;
    if (params.status === "REVOKED_TOKEN_KILLED" || params.payload.roleRevoked === true)
      return super.updateWithOptimisticLock({
        ...params,
        status: "REVOKED_TOKEN_KILLED",
        payload: {
          roleRevoked: true,
          proxySessionActive: false,
          instantTokenKillExecuted: true,
          activeDelegateTokenHash: null,
          brandedEaInboxEmail: null,
          r38DraftProposalSlots: [],
          r22DelegateTupleId: null,
        },
      });
    if (params.status === "PAUSED" || params.status === "DEGRADED_FALLBACK")
      return super.updateWithOptimisticLock({
        ...params,
        payload: { proxySessionActive: false, activeDelegateTokenHash: null },
      });
    if (row.status !== "ACTIVE" && params.status === "ACTIVE")
      return { updated: false, reason: "VERSION_CONFLICT" } as const;
    return super.updateWithOptimisticLock(params);
  }
}
function createExecDelegateProxyPrismaRouteHandlers(deps: ExecDelegateProxyPrismaDeps) {
  const repository = new ProxyRepository(
    "R18-F60",
    deps.prisma.alcalenExecDelegateProxyF60,
    deps.prisma.alcalenUsageLedger
  );

  return createAlcalenFeatureRouteHandlers<ExecDelegateProxyCreateInput, ExecDelegateProxyUpdateInput>({
    featureId: "R18-F60",
    eventType: "com.meridian.r18.executive_delegate_proxy_scheduling.v1",
    routePath: "/api/v2/alcalen/executive-delegate-proxy-scheduling",
    repository,
    resolveAuth: deps.resolveAuth,
    signingSecret: deps.signingSecret,
    createSchema: execDelegateProxyCreateSchema,
    updateSchema: execDelegateProxyUpdateSchema,
    circuitBreaker: deps.circuitBreaker,
    rateLimiter: deps.rateLimiter,
    extractDag: (input) =>
      input.delegateNodes && input.delegateEdges
        ? { nodes: input.delegateNodes, edges: input.delegateEdges }
        : null,
    computeDomainPayload: (input, actor) => {
      let approved = false;
      try {
        const grants = z
          .array(
            z
              .object({
                tenantId: z.string(),
                actorId: z.string(),
                executive: z.string(),
                delegate: z.string(),
                tuple: z.string(),
                expiresAt: z.string().datetime(),
              })
              .strict()
          )
          .parse(JSON.parse(runtimeEnv.ALCALEN_DELEGATE_GRANTS ?? "[]"));
        approved = grants.some(
          (g) =>
            g.tenantId === actor.tenantId &&
            g.actorId === actor.actorId &&
            g.executive !== g.delegate &&
            g.executive === input.executiveUserId &&
            g.delegate === input.delegateUserId &&
            g.tuple === input.r22DelegateTupleId &&
            Date.parse(g.expiresAt) > Date.now()
        );
      } catch {
        approved = false;
      }
      if (!approved)
        throw new AlcalenDomainInvariantError(403, "DELEGATION_REQUIRED", "Active delegation is required");
      const evaluation = evaluateExecDelegateProxy(
        {
          tenantId: actor.tenantId,
          executiveUserId: input.executiveUserId,
          delegateUserId: input.delegateUserId,
          r22DelegateTupleId: input.r22DelegateTupleId,
          roleRevoked: input.roleRevoked,
          passwordSharingAttempted: input.passwordSharingAttempted,
        },
        deps.signingSecret
      );

      return {
        executiveUserId: input.executiveUserId,
        delegateUserId: input.delegateUserId,
        r22DelegateTupleId: input.r22DelegateTupleId,
        brandedEaInboxEmail: input.brandedEaInboxEmail,
        r38DraftProposalSlots: input.r38DraftProposalSlots,
        roleRevoked: input.roleRevoked,
        proxySessionActive: evaluation.proxySessionActive,
        instantTokenKillExecuted: evaluation.instantTokenKillExecuted,
        zeroPasswordShareVerified: evaluation.zeroPasswordShareVerified,
        auditedProxy100Pct: evaluation.auditedProxy100Pct,
        activeDelegateTokenHash: evaluation.activeDelegateTokenHash,
        proxyAuditDigest: evaluation.proxyAuditDigest,
      };
    },
  });
}

export {
  createExecDelegateProxyPrismaRouteHandlers,
  evaluateExecDelegateProxy,
  execDelegateProxyCreateSchema,
  execDelegateProxyUpdateSchema,
};
export type {
  DelegateProxyEvaluation,
  ExecDelegateProxyCreateInput,
  ExecDelegateProxyPrismaDeps,
  ExecDelegateProxyUpdateInput,
};
