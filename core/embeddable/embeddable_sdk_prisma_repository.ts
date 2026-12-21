import { createHmac, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import type { AlcalenRole, GuardDecision } from "../../apps/api/v2/src/modules/alcalen/alcalen-auth";
import type { AlcalenBatch2PrismaClient } from "../../apps/api/v2/src/modules/alcalen/alcalen-prisma-types";
import {
  isHttpsSafeUrl,
  type TenantCircuitBreaker,
  type TenantTokenBucketLimiter,
} from "../../apps/api/v2/src/modules/alcalen/alcalen-resilience";
import {
  createAlcalenFeatureRouteHandlers,
  PrismaAlcalenStateRepository,
} from "../../apps/api/v2/src/modules/alcalen/alcalen-route-handler";

const embeddableSdkCreateSchema = z.object({
  brandSlug: z
    .string()
    .min(2)
    .max(80)
    .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/),
  allowedOrigins: z
    .array(
      z
        .string()
        .url()
        .refine(
          (v) => isHttpsSafeUrl(v) && new URL(v).origin === v && !v.includes("*"),
          "Expected exact public HTTPS origin"
        )
    )
    .min(1)
    .max(50)
    .refine((v) => new Set(v).size === v.length, "Duplicate origin"),
  webhookUrl: z.string().url().refine(isHttpsSafeUrl, {
    message: "webhookUrl must be a public HTTPS URL (no loopback, link-local, or private IP targets)",
  }),
  retryMaxAttempts: z.number().int().min(1).max(10).default(5),
  idempotencyKey: z.string().min(4).optional(),
});

const embeddableSdkUpdateSchema = z.object({
  id: z.string().min(1),
  expectedVersion: z.number().int().min(1),
  status: z.enum(["ACTIVE", "SUSPENDED", "REVOKED", "DEGRADED_FALLBACK"]).optional(),
});

type EmbeddableSdkCreateInput = z.infer<typeof embeddableSdkCreateSchema>;
type EmbeddableSdkUpdateInput = z.infer<typeof embeddableSdkUpdateSchema>;

interface EmbeddableSdkPrismaDeps {
  prisma: Pick<AlcalenBatch2PrismaClient, "alcalenCoreF07State" | "alcalenUsageLedger">;
  resolveAuth: (req: {
    headers: Record<string, string | string[] | undefined>;
    requestedTenantId?: string;
    requiredRoles?: readonly AlcalenRole[];
  }) => Promise<GuardDecision>;
  signingSecret: string;
  circuitBreaker?: TenantCircuitBreaker;
  rateLimiter?: TenantTokenBucketLimiter;
}

function computeBackoffScheduleMs(retryMaxAttempts: number): number[] {
  const schedule: number[] = [];
  for (let attempt = 0; attempt < retryMaxAttempts; attempt += 1) {
    schedule.push(100 * 2 ** attempt);
  }
  return schedule;
}

function mintEmbedTokenHash(
  signingSecret: string,
  params: {
    tenantId: string;
    actorId: string;
    brandSlug: string;
    allowedOrigins: readonly string[];
    webhookUrl: string;
  }
): string {
  return createHmac("sha256", signingSecret)
    .update(
      JSON.stringify({
        featureId: "R18-F07",
        tenantId: params.tenantId,
        actorId: params.actorId,
        brandSlug: params.brandSlug,
        allowedOrigins: [...params.allowedOrigins],
        webhookUrl: params.webhookUrl,
      }),
      "utf8"
    )
    .digest("hex");
}

/**
 * Verifies an embed token hash using constant-time comparison to prevent timing attacks.
 */
function verifyEmbedTokenHash(expectedTokenHash: string, candidateHash: string): boolean {
  if (!expectedTokenHash || !candidateHash) {
    return false;
  }
  const expectedBuf = Buffer.from(expectedTokenHash, "utf8");
  const candidateBuf = Buffer.from(candidateHash, "utf8");
  if (expectedBuf.length !== candidateBuf.length) {
    return false;
  }
  return timingSafeEqual(expectedBuf, candidateBuf);
}

function createEmbeddableSdkPrismaRouteHandlers(deps: EmbeddableSdkPrismaDeps) {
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
            allowedOrigins: [],
            webhookUrl: null,
            embedTokenHash: null,
            retryMaxAttempts: 0,
            backoffScheduleMs: [],
          },
        });
      return super.updateWithOptimisticLock(params);
    }
  }
  const repository = new DecisionRepository(
    "R18-F07",
    deps.prisma.alcalenCoreF07State,
    deps.prisma.alcalenUsageLedger
  );

  return createAlcalenFeatureRouteHandlers<EmbeddableSdkCreateInput, EmbeddableSdkUpdateInput>({
    featureId: "R18-F07",
    eventType: "com.meridian.r18.embeddable_white_label_booking_sdk.v1",
    routePath: "/api/v2/alcalen/embeddable-white-label-booking-sdk",
    repository,
    resolveAuth: deps.resolveAuth,
    signingSecret: deps.signingSecret,
    createSchema: embeddableSdkCreateSchema,
    updateSchema: embeddableSdkUpdateSchema,
    circuitBreaker: deps.circuitBreaker,
    rateLimiter: deps.rateLimiter,
    computeDomainPayload: (input, actor, degraded) => {
      const embedTokenHash = mintEmbedTokenHash(deps.signingSecret, {
        tenantId: actor.tenantId,
        actorId: actor.actorId,
        brandSlug: input.brandSlug,
        allowedOrigins: input.allowedOrigins,
        webhookUrl: input.webhookUrl,
      });
      const backoffScheduleMs = computeBackoffScheduleMs(input.retryMaxAttempts);

      return {
        brandSlug: input.brandSlug,
        allowedOrigins: input.allowedOrigins,
        webhookUrl: input.webhookUrl,
        retryMaxAttempts: input.retryMaxAttempts,
        backoffScheduleMs,
        embedTokenHash,
        recordedByActorId: actor.actorId,
        degradedFallback: degraded,
      };
    },
  });
}

export {
  computeBackoffScheduleMs,
  createEmbeddableSdkPrismaRouteHandlers,
  embeddableSdkCreateSchema,
  embeddableSdkUpdateSchema,
  mintEmbedTokenHash,
  verifyEmbedTokenHash,
};
export type { EmbeddableSdkCreateInput, EmbeddableSdkPrismaDeps, EmbeddableSdkUpdateInput };
