import { createHash, createHmac } from "node:crypto";
import { z } from "zod";
import type { AlcalenRole, GuardDecision } from "../../apps/api/v2/src/modules/alcalen/alcalen-auth";
import { runtimeEnv } from "../../apps/api/v2/src/modules/alcalen/alcalen-env";
import type { AlcalenBatch3PrismaClient } from "../../apps/api/v2/src/modules/alcalen/alcalen-prisma-types";
import type {
  TenantCircuitBreaker,
  TenantTokenBucketLimiter,
} from "../../apps/api/v2/src/modules/alcalen/alcalen-resilience";
import {
  AlcalenDomainInvariantError,
  createAlcalenFeatureRouteHandlers,
  PrismaAlcalenStateRepository,
} from "../../apps/api/v2/src/modules/alcalen/alcalen-route-handler";
import { signReview } from "./review-proof";

const jsonSchemaPropertySchema = z
  .object({
    type: z.enum(["string", "number", "boolean"]),
    description: z.string().min(1).optional(),
  })
  .strict();

const mcpToolSchemaContract = z
  .object({
    type: z.literal("object"),
    required: z.array(z.string().min(1)).default([]),
    properties: z.record(z.string().min(1), jsonSchemaPropertySchema),
    additionalProperties: z.literal(false),
  })
  .strict();

type McpToolSchema = z.infer<typeof mcpToolSchemaContract>;
type McpRiskTier = "low" | "medium" | "high";
type McpApprovalState = "PENDING_APPROVAL" | "AUTO_APPROVED";

function matchesJsonSchemaType(value: unknown, expectedType: string): boolean {
  if (expectedType === "string") return typeof value === "string";
  if (expectedType === "number") return typeof value === "number" && Number.isFinite(value);
  if (expectedType === "boolean") return typeof value === "boolean";
  if (expectedType === "array") return Array.isArray(value);
  if (expectedType === "object") {
    return typeof value === "object" && value !== null && !Array.isArray(value);
  }
  return false;
}

function validateToolSchemaParameters(
  schema: McpToolSchema,
  args: Record<string, unknown>
): { valid: boolean; errors: string[] } {
  const errors: string[] = [];
  for (const requiredKey of schema.required) {
    if (
      !Object.getOwnPropertyDescriptor(args, requiredKey) ||
      !Object.getOwnPropertyDescriptor(schema.properties, requiredKey) ||
      args[requiredKey] === undefined ||
      args[requiredKey] === null
    ) {
      errors.push(`Missing required parameter: ${requiredKey}`);
    }
  }
  for (const [key, value] of Object.entries(args)) {
    const prop = schema.properties[key];
    if (!prop || !Object.getOwnPropertyDescriptor(schema.properties, key)) {
      if (schema.additionalProperties === false) {
        errors.push(`Unexpected parameter not allowed by schema: ${key}`);
      }
      continue;
    }
    if (!matchesJsonSchemaType(value, prop.type)) {
      errors.push(`Parameter ${key} expected type ${prop.type}`);
    }
  }
  return { valid: errors.length === 0, errors };
}

const capabilitySchema = z
  .object({
    tenantId: z.string().min(1),
    actorId: z.string().min(1),
    tokenHash: z.string().regex(/^[0-9a-f]{64}$/),
    scope: z.string().min(3),
    serverId: z.string().min(2),
    toolName: z.string().min(2),
    toolVersion: z.string().min(1),
    schemaHash: z.string().regex(/^[0-9a-f]{64}$/),
    riskTier: z.enum(["low", "medium", "high"]),
    expiresAt: z.string().datetime(),
  })
  .strict();
function digest(text: string) {
  return createHash("sha256").update(text).digest("hex");
}
function verifyR22CapabilityToken(
  params: {
    capabilityToken: string;
    requiredScope: string;
    tenantId: string;
    actorId: string;
    serverId: string;
    toolName: string;
    toolVersion: string;
    schemaFingerprint: string;
    riskTier: McpRiskTier;
  },
  registry = runtimeEnv.ALCALEN_MCP_GRANTS
): { authorized: boolean; capabilityTokenDigest: string } {
  const capabilityTokenDigest = digest(params.capabilityToken);
  const denied = { authorized: false, capabilityTokenDigest };
  if (!registry) return denied;
  try {
    const grants = z.array(capabilitySchema).parse(JSON.parse(registry));
    const matches = grants.filter((grant) => grant.tokenHash === capabilityTokenDigest);
    const grant = matches[0];
    if (matches.length !== 1 || !grant) return denied;
    const authorized =
      grant.tenantId === params.tenantId &&
      grant.actorId === params.actorId &&
      grant.scope === params.requiredScope &&
      grant.serverId === params.serverId &&
      grant.toolName === params.toolName &&
      grant.toolVersion === params.toolVersion &&
      grant.riskTier === params.riskTier &&
      grant.schemaHash === params.schemaFingerprint &&
      Date.parse(grant.expiresAt) > Date.now();
    return { authorized, capabilityTokenDigest };
  } catch {
    return denied;
  }
}
function resolveApprovalState(riskTier: McpRiskTier, requiresHumanApproval?: boolean): McpApprovalState {
  if (riskTier === "high" || requiresHumanApproval === true) {
    return "PENDING_APPROVAL";
  }
  return "AUTO_APPROVED";
}

const mcpGatewayCreateSchema = z
  .object({
    serverId: z.string().min(2),
    toolName: z.string().min(2),
    toolVersion: z.string().min(1).default("1.0.0"),
    toolSchema: mcpToolSchemaContract,
    arguments: z.record(z.string(), z.unknown()),
    capabilityToken: z.string().min(16),
    requiredScope: z.string().min(3),
    grantedScopes: z.array(z.string().min(3)).min(1),
    riskTier: z.enum(["low", "medium", "high"]),
    requiresHumanApproval: z.boolean().optional(),
    idempotencyKey: z.string().min(4).optional(),
    workflowNodes: z.array(z.string().min(1)).optional(),
    workflowEdges: z.array(z.object({ from: z.string().min(1), to: z.string().min(1) })).optional(),
  })
  .superRefine((data, ctx) => {
    const validation = validateToolSchemaParameters(data.toolSchema, data.arguments);
    if (!validation.valid) {
      for (const message of validation.errors) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["arguments"], message });
      }
    }
    const hasScope = data.grantedScopes.includes(data.requiredScope) || data.grantedScopes.includes("mcp:*");
    if (!hasScope) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["grantedScopes"],
        message: `R22 capability token missing required scope: ${data.requiredScope}`,
      });
    }
  });

const mcpGatewayUpdateSchema = z
  .object({
    id: z.string().min(1),
    expectedVersion: z.number().int().min(1),
    status: z.enum(["PENDING_APPROVAL", "APPROVED", "REJECTED"]).optional(),
    approvalDecision: z.enum(["APPROVE", "REJECT"]).optional(),
    reviewerNote: z.string().max(500).optional(),
    reviewedArguments: z.record(z.union([z.string(), z.number().finite(), z.boolean()])).optional(),
  })
  .strict()
  .refine(
    (input) =>
      (input.reviewedArguments === undefined || input.status === "APPROVED") &&
      (input.status === "APPROVED") === (input.approvalDecision === "APPROVE") &&
      (input.approvalDecision !== "REJECT" || input.status === "REJECTED"),
    "Decision and approval status disagree"
  );

type McpGatewayCreateInput = z.infer<typeof mcpGatewayCreateSchema>;
type McpGatewayUpdateInput = z.infer<typeof mcpGatewayUpdateSchema>;

interface McpGatewayPrismaDeps {
  prisma: Pick<AlcalenBatch3PrismaClient, "alcalenMcpToolInvocationF12" | "alcalenUsageLedger">;
  resolveAuth: (req: {
    headers: Record<string, string | string[] | undefined>;
    requestedTenantId?: string;
    requiredRoles?: readonly AlcalenRole[];
  }) => Promise<GuardDecision>;
  signingSecret: string;
  circuitBreaker?: TenantCircuitBreaker;
  rateLimiter?: TenantTokenBucketLimiter;
}

function hasActiveCapability(data: Record<string, unknown>, tenantId: string) {
  try {
    const matches = z
      .array(capabilitySchema)
      .parse(JSON.parse(runtimeEnv.ALCALEN_MCP_GRANTS ?? "[]"))
      .filter((g) => g.tokenHash === data.capabilityTokenDigest);
    if (matches.length !== 1) return false;
    const [grant] = matches;
    return (
      grant.tenantId === tenantId &&
      grant.actorId === data.requesterId &&
      grant.serverId === data.serverId &&
      grant.scope === data.requiredScope &&
      grant.toolName === data.toolName &&
      grant.toolVersion === data.toolVersion &&
      grant.schemaHash === data.schemaFingerprint &&
      grant.riskTier === data.riskTier &&
      Date.parse(grant.expiresAt) > Date.now()
    );
  } catch {
    return false;
  }
}
function argumentProof(secret: string, tenant: string, requester: string, args: Record<string, unknown>) {
  const sorted = Object.keys(args)
    .sort()
    .map((k) => [k, args[k]]);
  return createHmac("sha256", secret)
    .update(JSON.stringify(["mcp.arguments.v2", tenant, requester, sorted]))
    .digest("hex");
}
class InvocationRepository extends PrismaAlcalenStateRepository {
  reviewerId?: string;
  constructor(
    model: McpGatewayPrismaDeps["prisma"],
    private readonly secret: string
  ) {
    super("R18-F12", model.alcalenMcpToolInvocationF12, model.alcalenUsageLedger);
  }
  override async updateWithOptimisticLock(
    params: Parameters<PrismaAlcalenStateRepository["updateWithOptimisticLock"]>[0]
  ) {
    const row = await this.findActiveById(params.tenantId, params.id);
    if (!row) return { updated: false, reason: "NOT_FOUND" } as const;
    const conflict = { updated: false, reason: "VERSION_CONFLICT" } as const;
    if (row.version !== params.expectedVersion || row.status !== "PENDING_APPROVAL") return conflict;
    const data = JSON.parse(row.payloadJson);
    if (params.status === "APPROVED" || params.status === "REJECTED") {
      if (!this.reviewerId || !data.requesterId || this.reviewerId === data.requesterId)
        throw new AlcalenDomainInvariantError(
          403,
          "INDEPENDENT_REVIEW_REQUIRED",
          "A separate administrator must review this request"
        );
      if (params.status === "APPROVED" && !hasActiveCapability(data, params.tenantId))
        throw new AlcalenDomainInvariantError(
          403,
          "CAPABILITY_DENIED",
          "Capability has expired or been withdrawn"
        );
      const args = params.payload.reviewedArguments;
      if (
        params.status === "APPROVED" &&
        (!args ||
          data.argumentProofVersion !== 2 ||
          argumentProof(this.secret, params.tenantId, data.requesterId, args as Record<string, unknown>) !==
            data.argumentDigest)
      )
        return conflict;
      const operation = JSON.stringify([
        data.serverId,
        data.toolName,
        data.toolVersion,
        data.riskTier,
        data.requiredScope,
        data.capabilityTokenDigest,
        data.schemaFingerprint,
        data.argumentDigest,
      ]);
      const decision = params.status === "APPROVED" ? "APPROVE" : "REJECT";
      const receipt = signReview(
        {
          kind: "tool",
          tenantId: params.tenantId,
          id: row.id,
          expectedVersion: row.version,
          requesterId: data.requesterId,
          reviewerId: this.reviewerId,
          operation,
          decision,
        },
        this.secret
      );
      return super.updateWithOptimisticLock({
        ...params,
        payload: {
          ...receipt,
          reviewerNote: params.payload.reviewerNote ?? null,
          approvalState: params.status,
          approvalDecision: params.status === "APPROVED" ? "APPROVE" : "REJECT",
          capabilityAuthorized: params.status === "APPROVED",
        },
      });
    }
    if (params.payload.reviewerNote !== undefined) return conflict;
    return super.updateWithOptimisticLock(params);
  }
}
function invocationHandlers(deps: McpGatewayPrismaDeps, review = false) {
  const repository = new InvocationRepository(deps.prisma, deps.signingSecret);
  const base = createAlcalenFeatureRouteHandlers<McpGatewayCreateInput, McpGatewayUpdateInput>({
    featureId: "R18-F12",
    eventType: "com.meridian.r18.typed_mcp_server_tool_schema_contract.v1",
    routePath: "/api/v2/alcalen/typed-mcp-server-tool-schema-contract",
    repository,
    resolveAuth: async (request) => {
      if (!review) return deps.resolveAuth(request);
      const auth = await deps.resolveAuth({ ...request, requiredRoles: ["admin"] });
      if (auth.ok) repository.reviewerId = auth.actor.actorId;
      return auth;
    },
    signingSecret: deps.signingSecret,
    createSchema: mcpGatewayCreateSchema,
    updateSchema: mcpGatewayUpdateSchema,
    circuitBreaker: deps.circuitBreaker,
    rateLimiter: deps.rateLimiter,
    extractDag: (input) =>
      input.workflowNodes && input.workflowEdges
        ? { nodes: input.workflowNodes, edges: input.workflowEdges }
        : null,
    computeDomainPayload: (input, actor, degraded) => {
      const schemaFingerprint = digest(JSON.stringify(input.toolSchema));
      const capability = verifyR22CapabilityToken({
        capabilityToken: input.capabilityToken,
        actorId: actor.actorId,
        serverId: input.serverId,
        toolName: input.toolName,
        toolVersion: input.toolVersion,
        schemaFingerprint,
        riskTier: input.riskTier,
        requiredScope: input.requiredScope,
        tenantId: actor.tenantId,
      });
      if (!capability.authorized || degraded)
        throw new AlcalenDomainInvariantError(
          403,
          "CAPABILITY_DENIED",
          "No active capability for this tool and principal"
        );
      const approvalState = resolveApprovalState(input.riskTier, input.requiresHumanApproval);

      return {
        contractVersion: "contracts.mcp.gateway.v1",
        requesterId: actor.actorId,
        serverId: input.serverId,
        toolName: input.toolName,
        toolVersion: input.toolVersion,
        schemaFingerprint,
        argumentDigest: argumentProof(deps.signingSecret, actor.tenantId, actor.actorId, input.arguments),
        argumentProofVersion: 2,
        requiredScope: input.requiredScope,
        capabilityAuthorized: capability.authorized,
        capabilityTokenDigest: capability.capabilityTokenDigest,
        riskTier: input.riskTier,
        approvalState,
        degradedFallback: degraded,
      };
    },
  });

  return base;
}
function createMcpGatewayPrismaRouteHandlers(deps: McpGatewayPrismaDeps) {
  const base = invocationHandlers(deps);
  // Each review binds its own principal. Parallel reviewers only share resilience controls.
  const review = (request: Request) =>
    invocationHandlers({ ...deps, rateLimiter: base.limiter, circuitBreaker: base.circuit }, true).PATCH(
      request
    );
  return {
    ...base,
    PATCH: review,
    handleGet: base.GET,
    handlePost: base.POST,
    handlePatch: review,
    handleDelete: base.DELETE,
  };
}

export {
  createMcpGatewayPrismaRouteHandlers,
  mcpGatewayCreateSchema,
  mcpGatewayUpdateSchema,
  mcpToolSchemaContract,
  resolveApprovalState,
  validateToolSchemaParameters,
  verifyR22CapabilityToken,
};
export type {
  McpApprovalState,
  McpGatewayCreateInput,
  McpGatewayPrismaDeps,
  McpGatewayUpdateInput,
  McpRiskTier,
  McpToolSchema,
};
