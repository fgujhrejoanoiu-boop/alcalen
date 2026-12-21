import { createCipheriv, createHash, randomBytes } from "node:crypto";
import { z } from "zod";
import type { AlcalenRole, GuardDecision } from "../../apps/api/v2/src/modules/alcalen/alcalen-auth";
import type { AlcalenBatch10PrismaClient } from "../../apps/api/v2/src/modules/alcalen/alcalen-prisma-types";
import type {
  TenantCircuitBreaker,
  TenantTokenBucketLimiter,
} from "../../apps/api/v2/src/modules/alcalen/alcalen-resilience";
import {
  createAlcalenFeatureRouteHandlers,
  PrismaAlcalenStateRepository,
} from "../../apps/api/v2/src/modules/alcalen/alcalen-route-handler";
import { comparison, resolveDelta, retryPolicy } from "./conflicts";

const managedCalendarSyncCreateSchema = z.object({
  delta: comparison.optional(),
  providerStatus: z.number().int().min(100).max(599).optional(),
  retryAfterSec: z.number().int().min(0).max(86400).optional(),
  provider: z.enum(["google", "microsoft_graph", "exchange_ews", "caldav"]),
  accountEmail: z.string().email().max(180),
  oauthAccessToken: z.string().min(8).max(4096),
  workerPoolShard: z.string().min(1).max(64).default("pool-primary-01"),
  webhookDeltaLatencyMs: z.number().int().min(1).max(60_000).default(850),
  providerRateLimitHits: z.number().int().min(0).max(50).default(0),
  r03WebhookTopic: z.string().min(1).max(128).default("r03.calendar.delta.v1"),
  r07TelemetryMetricKey: z.string().min(1).max(128).default("r07.cal_sync.delta_ms"),
  syncCursor: z.string().min(1).max(256).default("cursor-initial"),
  idempotencyKey: z.string().min(4).optional(),
  syncNodes: z.array(z.string()).optional(),
  syncEdges: z.array(z.object({ from: z.string(), to: z.string() })).optional(),
});

const managedCalendarSyncUpdateSchema = z.object({
  id: z.string().min(1),
  expectedVersion: z.number().int().min(1),
  status: z.enum(["ACTIVE", "PAUSED", "BACKOFF_THROTTLED", "DEGRADED_FALLBACK"]).optional(),
  webhookDeltaLatencyMs: z.number().int().min(1).max(60_000).optional(),
  providerRateLimitHits: z.number().int().min(0).max(50).optional(),
  syncCursor: z.string().min(1).max(256).optional(),
});

type ManagedCalendarSyncCreateInput = z.infer<typeof managedCalendarSyncCreateSchema>;
type ManagedCalendarSyncUpdateInput = z.infer<typeof managedCalendarSyncUpdateSchema>;

interface ManagedCalendarSyncPrismaDeps {
  prisma: Pick<AlcalenBatch10PrismaClient, "alcalenCalendarSyncConnectionF46" | "alcalenUsageLedger">;
  resolveAuth: (req: {
    headers: Record<string, string | string[] | undefined>;
    requestedTenantId?: string;
    requiredRoles?: readonly AlcalenRole[];
  }) => Promise<GuardDecision>;
  signingSecret: string;
  circuitBreaker?: TenantCircuitBreaker;
  rateLimiter?: TenantTokenBucketLimiter;
}

interface EncryptedTokenEnvelope {
  algorithm: "aes-256-gcm";
  ivHex: string;
  authTagHex: string;
  ciphertextHex: string;
  keyFingerprint: string;
  context?: string;
}

function encryptOAuthTokenAes256Gcm(
  plaintextToken: string,
  signingSecret: string,
  context?: string
): EncryptedTokenEnvelope {
  const key = createHash("sha256").update(signingSecret).digest();
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  if (context) cipher.setAAD(Buffer.from(context));
  const encrypted = Buffer.concat([cipher.update(plaintextToken, "utf8"), cipher.final()]);
  const authTag = cipher.getAuthTag();
  const keyFingerprint = createHash("sha256").update(key).digest("hex").slice(0, 16);
  return {
    algorithm: "aes-256-gcm",
    ivHex: iv.toString("hex"),
    authTagHex: authTag.toString("hex"),
    ciphertextHex: encrypted.toString("hex"),
    keyFingerprint,
    context,
  };
}

function computeAdaptiveBackoffPlan(
  rateLimitHits: number,
  webhookDeltaLatencyMs: number
): {
  backoffMs: number;
  adaptiveBackoffActive: boolean;
  slaWithin3sDelta: boolean;
  recommendedState: "ACTIVE" | "BACKOFF_THROTTLED";
} {
  const clampedHits = Math.max(0, Math.min(10, rateLimitHits));
  const backoffMs = clampedHits === 0 ? 0 : Math.min(60_000, 500 * 2 ** (clampedHits - 1));
  const adaptiveBackoffActive = clampedHits > 0;
  return {
    backoffMs,
    adaptiveBackoffActive,
    slaWithin3sDelta: webhookDeltaLatencyMs < 3000,
    recommendedState: adaptiveBackoffActive ? "BACKOFF_THROTTLED" : "ACTIVE",
  };
}

function createManagedCalendarSyncPrismaRouteHandlers(deps: ManagedCalendarSyncPrismaDeps) {
  const repository = new PrismaAlcalenStateRepository(
    "R18-F46",
    deps.prisma.alcalenCalendarSyncConnectionF46,
    deps.prisma.alcalenUsageLedger
  );

  return createAlcalenFeatureRouteHandlers<ManagedCalendarSyncCreateInput, ManagedCalendarSyncUpdateInput>({
    featureId: "R18-F46",
    eventType: "com.meridian.r18.managed_calendar_sync_engine_caldav_ews.v1",
    routePath: "/api/v2/alcalen/managed-calendar-sync-engine-caldav-ews",
    repository,
    resolveAuth: deps.resolveAuth,
    signingSecret: deps.signingSecret,
    createSchema: managedCalendarSyncCreateSchema,
    updateSchema: managedCalendarSyncUpdateSchema,
    circuitBreaker: deps.circuitBreaker,
    rateLimiter: deps.rateLimiter,
    extractDag: (input) =>
      input.syncNodes && input.syncEdges ? { nodes: input.syncNodes, edges: input.syncEdges } : null,
    computeDomainPayload: (input, actor) => {
      const encryptedOAuth = encryptOAuthTokenAes256Gcm(
        input.oauthAccessToken,
        deps.signingSecret,
        JSON.stringify([actor.tenantId, input.provider, input.accountEmail.toLowerCase()])
      );
      const backoffPlan = computeAdaptiveBackoffPlan(
        input.providerRateLimitHits,
        input.webhookDeltaLatencyMs
      );
      const syncDigest = createHash("sha256")
        .update(`${input.provider}|${input.accountEmail}|${input.workerPoolShard}|${input.syncCursor}`)
        .digest("hex");

      return {
        provider: input.provider,
        accountEmail: input.accountEmail,
        workerPoolShard: input.workerPoolShard,
        encryptedOAuth,
        webhookDeltaLatencyMs: input.webhookDeltaLatencyMs,
        providerRateLimitHits: input.providerRateLimitHits,
        adaptiveBackoffMs: backoffPlan.backoffMs,
        adaptiveBackoffActive: backoffPlan.adaptiveBackoffActive,
        slaWithin3sDelta: backoffPlan.slaWithin3sDelta,
        recommendedState: backoffPlan.recommendedState,
        r03WebhookTopic: input.r03WebhookTopic,
        r07TelemetryMetricKey: input.r07TelemetryMetricKey,
        syncCursor: input.syncCursor,
        conflictOutcome: input.delta ? resolveDelta(input.delta) : undefined,
        nextAction:
          input.providerStatus === undefined
            ? undefined
            : retryPolicy(input.providerStatus, input.retryAfterSec, input.providerRateLimitHits),
        syncDigest,
      };
    },
  });
}

export {
  computeAdaptiveBackoffPlan,
  createManagedCalendarSyncPrismaRouteHandlers,
  encryptOAuthTokenAes256Gcm,
  managedCalendarSyncCreateSchema,
  managedCalendarSyncUpdateSchema,
};
export type {
  EncryptedTokenEnvelope,
  ManagedCalendarSyncCreateInput,
  ManagedCalendarSyncPrismaDeps,
  ManagedCalendarSyncUpdateInput,
};
