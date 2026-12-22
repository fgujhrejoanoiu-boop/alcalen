import { createHash, createHmac } from "node:crypto";
import { z } from "zod";
import type { AlcalenRole, GuardDecision } from "../../apps/api/v2/src/modules/alcalen/alcalen-auth";
import type { AlcalenBatch14PrismaClient } from "../../apps/api/v2/src/modules/alcalen/alcalen-prisma-types";
import type {
  TenantCircuitBreaker,
  TenantTokenBucketLimiter,
} from "../../apps/api/v2/src/modules/alcalen/alcalen-resilience";
import {
  isHttpsSafeUrl,
  verifyHmacSignature,
} from "../../apps/api/v2/src/modules/alcalen/alcalen-resilience";
import {
  createAlcalenFeatureRouteHandlers,
  PrismaAlcalenStateRepository,
} from "../../apps/api/v2/src/modules/alcalen/alcalen-route-handler";

const workflowTriggerBridgeCreateSchema = z.object({
  workflowId: z.string().min(2).max(128),
  direction: z.enum(["outbound_trigger", "inbound_action", "bidirectional"]),
  triggerEvent: z.enum([
    "booking.created",
    "booking.rescheduled",
    "booking.cancelled",
    "booking.no_show",
    "poll.quorum_reached",
  ]),
  r03EndpointUrl: z
    .string()
    .url()
    .refine((value) => isHttpsSafeUrl(value) && !value.includes("#") && !value.includes("?"), {
      message: "r03EndpointUrl must be a safe public HTTPS URL",
    }),
  retryMaxAttempts: z.number().int().min(1).max(12).default(5),
  webhookSigningKey: z
    .string()
    .min(16)
    .max(512)
    .refine((value) => value.trim() === value, "Signing key contains whitespace")
    .optional(),
  dispatchLatencyMs: z.number().min(0).default(140),
  idempotencyKey: z.string().min(4).optional(),
  workflowNodes: z.array(z.string()).optional(),
  workflowEdges: z.array(z.object({ from: z.string(), to: z.string() })).optional(),
});

const workflowTriggerBridgeUpdateSchema = z.object({
  id: z.string().min(1),
  expectedVersion: z.number().int().min(1),
  status: z.enum(["ACTIVE", "PAUSED", "CIRCUIT_OPEN", "DEGRADED_FALLBACK"]).optional(),
  retryMaxAttempts: z.number().int().min(1).max(12).optional(),
});

type WorkflowTriggerBridgeCreateInput = z.infer<typeof workflowTriggerBridgeCreateSchema>;
type WorkflowTriggerBridgeUpdateInput = z.infer<typeof workflowTriggerBridgeUpdateSchema>;

interface WorkflowTriggerBridgePrismaDeps {
  prisma: Pick<AlcalenBatch14PrismaClient, "alcalenWorkflowTriggerBridgeF67" | "alcalenUsageLedger">;
  resolveAuth: (req: {
    headers: Record<string, string | string[] | undefined>;
    requestedTenantId?: string;
    requiredRoles?: readonly AlcalenRole[];
  }) => Promise<GuardDecision>;
  signingSecret: string;
  circuitBreaker?: TenantCircuitBreaker;
  rateLimiter?: TenantTokenBucketLimiter;
}

interface WorkflowTriggerEvaluation {
  slaCompliant: boolean;
  signingKeyHash: string | null;
  bridgeDigest: string;
  r03EnvelopeSignature: string;
}

function evaluateWorkflowTriggerBridge(
  tenantId: string,
  input: WorkflowTriggerBridgeCreateInput,
  signingSecret: string
): WorkflowTriggerEvaluation {
  const slaCompliant = input.dispatchLatencyMs <= 500;
  const signingKeyHash = input.webhookSigningKey
    ? createHmac("sha256", signingSecret).update(`${tenantId}|${input.webhookSigningKey}`).digest("hex")
    : null;
  const { bridgeDigest, r03EnvelopeSignature } = workflowProof(tenantId, input, signingSecret);
  return {
    slaCompliant,
    signingKeyHash,
    bridgeDigest,
    r03EnvelopeSignature,
  };
}

function workflowProof(
  tenantId: string,
  input: {
    workflowId: string;
    direction: string;
    triggerEvent: string;
    r03EndpointUrl: string;
    retryMaxAttempts: number;
  },
  signingSecret: string
) {
  const canonical = `${tenantId}|${input.workflowId}|${input.direction}|${input.triggerEvent}|${input.r03EndpointUrl}|${input.retryMaxAttempts}`;
  const bridgeDigest = createHash("sha256").update(canonical).digest("hex");
  const r03EnvelopeSignature = createHmac("sha256", signingSecret).update(bridgeDigest).digest("hex");

  return { bridgeDigest, r03EnvelopeSignature };
}
function verifyWorkflowWebhookSignature(
  payload: string,
  signatureHex: string,
  signingSecret: string
): boolean {
  return verifyHmacSignature(payload, signatureHex, signingSecret);
}

function buildWorkflowTriggerPayload(
  input: WorkflowTriggerBridgeCreateInput,
  tenantId: string,
  signingSecret: string,
  degraded: boolean
): Record<string, unknown> {
  const evaluation = evaluateWorkflowTriggerBridge(tenantId, input, signingSecret);
  return {
    contractVersion: "internal.core.v1",
    featureId: "R18-F67",
    workflowId: input.workflowId,
    direction: input.direction,
    triggerEvent: input.triggerEvent,
    r03EndpointUrl: input.r03EndpointUrl,
    retryMaxAttempts: input.retryMaxAttempts,
    dispatchLatencyMs: input.dispatchLatencyMs,
    slaCompliant: evaluation.slaCompliant,
    signingKeyHash: evaluation.signingKeyHash,
    bridgeDigest: evaluation.bridgeDigest,
    r03EnvelopeSignature: evaluation.r03EnvelopeSignature,
    degradedFallback: degraded,
  };
}

function createWorkflowTriggerBridgePrismaRouteHandlers(deps: WorkflowTriggerBridgePrismaDeps) {
  class LifecycleRepository extends PrismaAlcalenStateRepository {
    override async updateWithOptimisticLock(
      params: Parameters<PrismaAlcalenStateRepository["updateWithOptimisticLock"]>[0]
    ) {
      const row = await this.findActiveById(params.tenantId, params.id);
      if (!row) return { updated: false, reason: "NOT_FOUND" } as const;
      const conflict = { updated: false, reason: "VERSION_CONFLICT" } as const;
      if (row.version !== params.expectedVersion) return conflict;
      if (row.status === "CIRCUIT_OPEN" && params.status === "ACTIVE") return conflict;
      if (
        params.status === "PAUSED" ||
        params.status === "CIRCUIT_OPEN" ||
        params.status === "DEGRADED_FALLBACK"
      )
        return super.updateWithOptimisticLock({
          ...params,
          payload: { ...params.payload, r03EnvelopeSignature: null, bridgeDigest: null },
        });
      if ((params.status ?? row.status) === "ACTIVE") {
        const prior = JSON.parse(row.payloadJson);
        const proof = workflowProof(params.tenantId, { ...prior, ...params.payload }, deps.signingSecret);
        return super.updateWithOptimisticLock({ ...params, payload: { ...params.payload, ...proof } });
      }
      return super.updateWithOptimisticLock(params);
    }
  }
  const repository = new LifecycleRepository(
    "R18-F67",
    deps.prisma.alcalenWorkflowTriggerBridgeF67,
    deps.prisma.alcalenUsageLedger
  );

  return createAlcalenFeatureRouteHandlers({
    featureId: "R18-F67",
    eventType: "com.meridian.r18.r03_bi_directional_workflow_triggers.v1",
    routePath: "/api/v2/alcalen/r03-bi-directional-workflow-triggers",
    repository,
    resolveAuth: deps.resolveAuth,
    signingSecret: deps.signingSecret,
    createSchema: workflowTriggerBridgeCreateSchema,
    updateSchema: workflowTriggerBridgeUpdateSchema,
    circuitBreaker: deps.circuitBreaker,
    rateLimiter: deps.rateLimiter,
    extractDag: (input) =>
      input.workflowNodes && input.workflowEdges
        ? { nodes: input.workflowNodes, edges: input.workflowEdges }
        : null,
    computeDomainPayload: (input, actor, degraded) =>
      buildWorkflowTriggerPayload(input, actor.tenantId, deps.signingSecret, degraded),
  });
}

export {
  createWorkflowTriggerBridgePrismaRouteHandlers,
  evaluateWorkflowTriggerBridge,
  verifyWorkflowWebhookSignature,
  workflowTriggerBridgeCreateSchema,
  workflowTriggerBridgeUpdateSchema,
};
export type {
  WorkflowTriggerBridgeCreateInput,
  WorkflowTriggerBridgePrismaDeps,
  WorkflowTriggerBridgeUpdateInput,
  WorkflowTriggerEvaluation,
};
