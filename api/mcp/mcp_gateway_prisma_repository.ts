import { createHash } from "node:crypto";
import { z } from "zod";
import type { AlcalenRole, GuardDecision } from "../../apps/api/v2/src/modules/alcalen/alcalen-auth";
import type { AlcalenBatch3PrismaClient } from "../../apps/api/v2/src/modules/alcalen/alcalen-prisma-types";
import type {
  TenantCircuitBreaker,
  TenantTokenBucketLimiter,
} from "../../apps/api/v2/src/modules/alcalen/alcalen-resilience";
import {
  createAlcalenFeatureRouteHandlers,
  PrismaAlcalenStateRepository,
} from "../../apps/api/v2/src/modules/alcalen/alcalen-route-handler";

const jsonSchemaPropertySchema = z.object({
  type: z.enum(["string", "number", "boolean", "object", "array"]),
  description: z.string().min(1).optional(),
});

const mcpToolSchemaContract = z.object({
  type: z.literal("object"),
  required: z.array(z.string().min(1)).default([]),
  properties: z.record(z.string().min(1), jsonSchemaPropertySchema),
  additionalProperties: z.boolean().optional(),
});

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
    if (args[requiredKey] === undefined || args[requiredKey] === null) {
      errors.push(`Missing required parameter: ${requiredKey}`);
    }
  }
  for (const [key, value] of Object.entries(args)) {
    const prop = schema.properties[key];
    if (!prop) {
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

function verifyR22CapabilityToken(params: {
  capabilityToken: string;
  grantedScopes: readonly string[];
  requiredScope: string;
  tenantId: string;
  signingSecret: string;
}): { authorized: boolean; capabilityTokenDigest: string } {
  const capabilityTokenDigest = createHash("sha256")
    .update(`${params.tenantId}:${params.capabilityToken}:${params.signingSecret}`)
    .digest("hex");
  const authorized =
    params.grantedScopes.includes(params.requiredScope) || params.grantedScopes.includes("mcp:*");
  return { authorized, capabilityTokenDigest };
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

const mcpGatewayUpdateSchema = z.object({
  id: z.string().min(1),
  expectedVersion: z.number().int().min(1),
  status: z
    .enum(["PENDING_APPROVAL", "APPROVED", "REJECTED", "AUTO_APPROVED", "EXECUTED", "DEGRADED_FALLBACK"])
    .optional(),
  approvalDecision: z.enum(["APPROVE", "REJECT"]).optional(),
  reviewerNote: z.string().max(500).optional(),
});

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

function createMcpGatewayPrismaRouteHandlers(deps: McpGatewayPrismaDeps) {
  const repository = new PrismaAlcalenStateRepository(
    "R18-F12",
    deps.prisma.alcalenMcpToolInvocationF12,
    deps.prisma.alcalenUsageLedger
  );

  const base = createAlcalenFeatureRouteHandlers<McpGatewayCreateInput, McpGatewayUpdateInput>({
    featureId: "R18-F12",
    eventType: "com.meridian.r18.typed_mcp_server_tool_schema_contract.v1",
    routePath: "/api/v2/alcalen/typed-mcp-server-tool-schema-contract",
    repository,
    resolveAuth: deps.resolveAuth,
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
      const capability = verifyR22CapabilityToken({
        capabilityToken: input.capabilityToken,
        grantedScopes: input.grantedScopes,
        requiredScope: input.requiredScope,
        tenantId: actor.tenantId,
        signingSecret: deps.signingSecret,
      });
      const approvalState = resolveApprovalState(input.riskTier, input.requiresHumanApproval);
      const schemaFingerprint = createHash("sha256").update(JSON.stringify(input.toolSchema)).digest("hex");
      return {
        contractVersion: "contracts.mcp.gateway.v1",
        serverId: input.serverId,
        toolName: input.toolName,
        toolVersion: input.toolVersion,
        schemaFingerprint,
        validatedArguments: input.arguments,
        requiredScope: input.requiredScope,
        capabilityAuthorized: capability.authorized,
        capabilityTokenDigest: capability.capabilityTokenDigest,
        riskTier: input.riskTier,
        approvalState,
        degradedFallback: degraded,
      };
    },
  });

  return {
    ...base,
    handleGet: base.GET,
    handlePost: base.POST,
    handlePatch: base.PATCH,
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
