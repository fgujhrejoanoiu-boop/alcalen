import { createHmac } from "node:crypto";
import { z } from "zod";
import type { AlcalenRole, GuardDecision } from "../../apps/api/v2/src/modules/alcalen/alcalen-auth";
import type { AlcalenBatch2PrismaClient } from "../../apps/api/v2/src/modules/alcalen/alcalen-prisma-types";
import type {
  TenantCircuitBreaker,
  TenantTokenBucketLimiter,
} from "../../apps/api/v2/src/modules/alcalen/alcalen-resilience";
import {
  createAlcalenFeatureRouteHandlers,
  PrismaAlcalenStateRepository,
} from "../../apps/api/v2/src/modules/alcalen/alcalen-route-handler";

const r38AiRouterCreateSchema = z.object({
  promptText: z.string().min(2).max(4000),
  maxCostUsdMicros: z.number().int().min(10).max(5_000_000).default(10_000),
  maxLatencyMs: z.number().int().min(50).max(30_000).default(1500),
  minQualityScore: z.number().min(0).max(1).default(0.8),
  dlpMode: z.enum(["REDACT_STRICT", "BLOCK_ON_PII"]).default("REDACT_STRICT"),
  idempotencyKey: z.string().min(4).optional(),
  routeNodes: z.array(z.string()).optional(),
  routeEdges: z.array(z.object({ from: z.string(), to: z.string() })).optional(),
});

const r38AiRouterUpdateSchema = z.object({
  id: z.string().min(1),
  expectedVersion: z.number().int().min(1),
  status: z.enum(["ACTIVE", "COMPLETED", "BLOCKED_DLP", "DEGRADED_FALLBACK"]).optional(),
});

type R38AiRouterCreateInput = z.infer<typeof r38AiRouterCreateSchema>;
type R38AiRouterUpdateInput = z.infer<typeof r38AiRouterUpdateSchema>;

interface R38AiRouterPrismaDeps {
  prisma: Pick<AlcalenBatch2PrismaClient, "alcalenAiF10State" | "alcalenUsageLedger">;
  resolveAuth: (req: {
    headers: Record<string, string | string[] | undefined>;
    requestedTenantId?: string;
    requiredRoles?: readonly AlcalenRole[];
  }) => Promise<GuardDecision>;
  signingSecret: string;
  circuitBreaker?: TenantCircuitBreaker;
  rateLimiter?: TenantTokenBucketLimiter;
}

const MODEL_CATALOG = [
  { id: "gemini-2.5-flash-lite", costUsdMicros: 500, latencyMs: 180, quality: 0.84 },
  { id: "gemini-2.5-flash", costUsdMicros: 2500, latencyMs: 420, quality: 0.92 },
  { id: "gemini-2.5-pro", costUsdMicros: 15000, latencyMs: 1100, quality: 0.98 },
] as const;

/**
 * Validates a digit sequence against the Luhn checksum algorithm to avoid false-positive PAN redactions.
 */
function passesLuhnCheck(candidate: string): boolean {
  const digits = candidate.replace(/\D/g, "");
  if (digits.length < 13 || digits.length > 19) {
    return false;
  }
  let sum = 0;
  let shouldDouble = false;
  for (let i = digits.length - 1; i >= 0; i -= 1) {
    let digit = Number(digits[i]);
    if (shouldDouble) {
      digit *= 2;
      if (digit > 9) {
        digit -= 9;
      }
    }
    sum += digit;
    shouldDouble = !shouldDouble;
  }
  return sum % 10 === 0;
}

/**
 * Redacts SSNs, Luhn-verified credit cards, API keys, Bearer tokens, and email addresses
 * before persisting any routing trace. Never persists raw PII or credentials in payloadJson.
 */
function redactPromptDlp(rawPrompt: string): { sanitized: string; piiFindings: number } {
  let findings = 0;
  const countAndReplace = (input: string, regex: RegExp, token: string): string =>
    input.replace(regex, () => {
      findings += 1;
      return token;
    });

  let sanitized = countAndReplace(rawPrompt, /\b\d{3}-\d{2}-\d{4}\b/g, "[REDACTED_SSN]");
  sanitized = sanitized.replace(/\b(?:\d[ -]*?){13,16}\b/g, (match) => {
    if (!passesLuhnCheck(match)) {
      return match;
    }
    findings += 1;
    return "[REDACTED_PAN]";
  });
  sanitized = countAndReplace(sanitized, /\bsk-[A-Za-z0-9_-]{16,}\b/g, "[REDACTED_API_KEY]");
  sanitized = countAndReplace(sanitized, /\bghp_[A-Za-z0-9]{20,}\b/g, "[REDACTED_API_KEY]");
  sanitized = countAndReplace(sanitized, /\bBearer\s+[A-Za-z0-9._~+/=-]{16,}\b/gi, "Bearer [REDACTED_TOKEN]");
  sanitized = countAndReplace(
    sanitized,
    /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g,
    "[REDACTED_EMAIL]"
  );
  return { sanitized, piiFindings: findings };
}

function selectParetoModel(input: R38AiRouterCreateInput, degraded: boolean): string {
  if (degraded) {
    return MODEL_CATALOG[0].id;
  }
  for (const candidate of MODEL_CATALOG) {
    if (
      candidate.costUsdMicros <= input.maxCostUsdMicros &&
      candidate.latencyMs <= input.maxLatencyMs &&
      candidate.quality >= input.minQualityScore
    ) {
      return candidate.id;
    }
  }
  return MODEL_CATALOG[0].id;
}

function createR38AiRouterPrismaRouteHandlers(deps: R38AiRouterPrismaDeps) {
  const repository = new PrismaAlcalenStateRepository(
    "R18-F10",
    deps.prisma.alcalenAiF10State,
    deps.prisma.alcalenUsageLedger
  );

  return createAlcalenFeatureRouteHandlers<R38AiRouterCreateInput, R38AiRouterUpdateInput>({
    featureId: "R18-F10",
    eventType: "com.meridian.r18.r38_unified_ai_router_dlp_guardrails.v1",
    routePath: "/api/v2/alcalen/r38-unified-ai-router-dlp-guardrails",
    repository,
    resolveAuth: deps.resolveAuth,
    signingSecret: deps.signingSecret,
    createSchema: r38AiRouterCreateSchema,
    updateSchema: r38AiRouterUpdateSchema,
    circuitBreaker: deps.circuitBreaker,
    rateLimiter: deps.rateLimiter,
    extractDag: (input) =>
      input.routeNodes && input.routeEdges ? { nodes: input.routeNodes, edges: input.routeEdges } : null,
    computeDomainPayload: (input, actor, degraded) => {
      const dlp = redactPromptDlp(input.promptText);
      const selectedModel = selectParetoModel(input, degraded);
      const blockedByDlp = input.dlpMode === "BLOCK_ON_PII" && dlp.piiFindings > 0;
      const promptHash = createHmac("sha256", deps.signingSecret)
        .update(`${actor.tenantId}:${dlp.sanitized}`, "utf8")
        .digest("hex");
      return {
        contractVersion: "contracts.ai.router.openai.v1",
        selectedModel: blockedByDlp ? "BLOCKED_BY_DLP" : selectedModel,
        sanitizedPrompt: dlp.sanitized,
        piiFindings: dlp.piiFindings,
        blockedByDlp,
        promptHash,
        degradedFallback: degraded,
      };
    },
  });
}

export {
  createR38AiRouterPrismaRouteHandlers,
  passesLuhnCheck,
  r38AiRouterCreateSchema,
  r38AiRouterUpdateSchema,
  redactPromptDlp,
  selectParetoModel,
};
export type { R38AiRouterCreateInput, R38AiRouterPrismaDeps, R38AiRouterUpdateInput };
