import { createHash, createHmac } from "node:crypto";
import { z } from "zod";
import type { AlcalenRole, GuardDecision } from "../../apps/api/v2/src/modules/alcalen/alcalen-auth";
import type { AlcalenBatch14PrismaClient } from "../../apps/api/v2/src/modules/alcalen/alcalen-prisma-types";
import type {
  TenantCircuitBreaker,
  TenantTokenBucketLimiter,
} from "../../apps/api/v2/src/modules/alcalen/alcalen-resilience";
import {
  createAlcalenFeatureRouteHandlers,
  PrismaAlcalenStateRepository,
} from "../../apps/api/v2/src/modules/alcalen/alcalen-route-handler";

const agenticSchedulingMcpCreateSchema = z
  .object({
    agentClientId: z.string().min(2).max(128),
    mcpToolName: z.enum([
      "find_availability",
      "create_booking",
      "reschedule_booking",
      "cancel_booking",
      "list_event_types",
    ]),
    protocolVersion: z.string().min(4).max(32).default("2025-03-26"),
    capabilityScopes: z
      .array(z.enum(["calendar:read", "bookings:write", "event_types:read"]))
      .min(1)
      .max(3),
    humanApprovalRequired: z.boolean().default(false),
    dryRun: z.boolean().default(false),
    toolLatencyMs: z.number().finite().min(0).default(85),
    idempotencyKey: z.string().min(4).optional(),
    toolNodes: z.array(z.string()).optional(),
    toolEdges: z.array(z.object({ from: z.string(), to: z.string() })).optional(),
  })
  .refine((v) => {
    const required = {
      find_availability: "calendar:read",
      create_booking: "bookings:write",
      reschedule_booking: "bookings:write",
      cancel_booking: "bookings:write",
      list_event_types: "event_types:read",
    }[v.mcpToolName];
    return (
      v.capabilityScopes.some((s) => s === required) &&
      new Set(v.capabilityScopes).size === v.capabilityScopes.length
    );
  }, "Mismatched scheduling scopes");
const agenticSchedulingMcpUpdateSchema = z.object({
  id: z.string().min(1),
  expectedVersion: z.number().int().min(1),
  status: z.enum(["ACTIVE", "REVOKED", "DEGRADED_FALLBACK"]).optional(),
  humanApprovalRequired: z.literal(true).optional(),
});

type AgenticMcpExecutionMode = "DRY_RUN" | "AWAITING_APPROVAL";
type AgenticSchedulingMcpCreateInput = z.infer<typeof agenticSchedulingMcpCreateSchema>;
type AgenticSchedulingMcpUpdateInput = z.infer<typeof agenticSchedulingMcpUpdateSchema>;

interface AgenticSchedulingMcpPrismaDeps {
  prisma: Pick<AlcalenBatch14PrismaClient, "alcalenAgenticSchedulingMcpF69" | "alcalenUsageLedger">;
  resolveAuth: (req: {
    headers: Record<string, string | string[] | undefined>;
    requestedTenantId?: string;
    requiredRoles?: readonly AlcalenRole[];
  }) => Promise<GuardDecision>;
  signingSecret: string;
  circuitBreaker?: TenantCircuitBreaker;
  rateLimiter?: TenantTokenBucketLimiter;
}

interface AgenticSchedulingMcpEvaluation {
  executionMode: AgenticMcpExecutionMode;
  slaCompliant: boolean;
  invocationDigest: string;
  mcpReceiptSignature: string;
}

function evaluateAgenticMcpInvocation(
  tenantId: string,
  input: AgenticSchedulingMcpCreateInput,
  signingSecret: string
): AgenticSchedulingMcpEvaluation {
  const executionMode: AgenticMcpExecutionMode = input.dryRun ? "DRY_RUN" : "AWAITING_APPROVAL";
  const slaCompliant = input.toolLatencyMs <= 300;
  const sortedScopes = [...input.capabilityScopes].sort().join(",");
  const canonical = `${tenantId}|${input.agentClientId}|${input.mcpToolName}|${input.protocolVersion}|${sortedScopes}|${executionMode}|${input.toolLatencyMs}`;
  const invocationDigest = createHash("sha256").update(canonical).digest("hex");
  const mcpReceiptSignature = createHmac("sha256", signingSecret).update(invocationDigest).digest("hex");

  return {
    executionMode,
    slaCompliant,
    invocationDigest,
    mcpReceiptSignature,
  };
}

function buildAgenticMcpPayload(
  input: AgenticSchedulingMcpCreateInput,
  tenantId: string,
  signingSecret: string,
  degraded: boolean
): Record<string, unknown> {
  const evaluation = evaluateAgenticMcpInvocation(tenantId, input, signingSecret);
  return {
    contractVersion: "internal.core.v1",
    featureId: "R18-F69",
    agentClientId: input.agentClientId,
    mcpToolName: input.mcpToolName,
    protocolVersion: input.protocolVersion,
    capabilityScopes: input.capabilityScopes,
    humanApprovalRequired: !input.dryRun,
    dryRun: input.dryRun,
    toolLatencyMs: input.toolLatencyMs,
    executionMode: evaluation.executionMode,
    slaCompliant: evaluation.slaCompliant,
    invocationDigest: evaluation.invocationDigest,
    mcpReceiptSignature: evaluation.mcpReceiptSignature,
    degradedFallback: degraded,
  };
}

function createAgenticSchedulingMcpPrismaRouteHandlers(deps: AgenticSchedulingMcpPrismaDeps) {
  class DecisionRepository extends PrismaAlcalenStateRepository {
    override async updateWithOptimisticLock(
      params: Parameters<PrismaAlcalenStateRepository["updateWithOptimisticLock"]>[0]
    ) {
      const row = await this.findActiveById(params.tenantId, params.id);
      if (!row) return { updated: false, reason: "NOT_FOUND" } as const;
      if (row.version !== params.expectedVersion || row.status === "REVOKED")
        return { updated: false, reason: "VERSION_CONFLICT" } as const;
      if (params.status === "REVOKED")
        return super.updateWithOptimisticLock({
          ...params,
          payload: {
            capabilityScopes: [],
            humanApprovalRequired: true,
            executionMode: "REVOKED",
            invocationDigest: null,
            mcpReceiptSignature: null,
          },
        });
      return super.updateWithOptimisticLock(params);
    }
  }
  const repository = new DecisionRepository(
    "R18-F69",
    deps.prisma.alcalenAgenticSchedulingMcpF69,
    deps.prisma.alcalenUsageLedger
  );

  return createAlcalenFeatureRouteHandlers({
    featureId: "R18-F69",
    eventType: "com.meridian.r18.mcp_server_for_agentic_scheduling.v1",
    routePath: "/api/v2/alcalen/mcp-server-for-agentic-scheduling",
    repository,
    resolveAuth: deps.resolveAuth,
    signingSecret: deps.signingSecret,
    createSchema: agenticSchedulingMcpCreateSchema,
    updateSchema: agenticSchedulingMcpUpdateSchema,
    circuitBreaker: deps.circuitBreaker,
    rateLimiter: deps.rateLimiter,
    extractDag: (input) =>
      input.toolNodes && input.toolEdges ? { nodes: input.toolNodes, edges: input.toolEdges } : null,
    computeDomainPayload: (input, actor, degraded) =>
      buildAgenticMcpPayload(input, actor.tenantId, deps.signingSecret, degraded),
  });
}

export {
  agenticSchedulingMcpCreateSchema,
  agenticSchedulingMcpUpdateSchema,
  createAgenticSchedulingMcpPrismaRouteHandlers,
  evaluateAgenticMcpInvocation,
};
export type {
  AgenticMcpExecutionMode,
  AgenticSchedulingMcpCreateInput,
  AgenticSchedulingMcpEvaluation,
  AgenticSchedulingMcpPrismaDeps,
  AgenticSchedulingMcpUpdateInput,
};
