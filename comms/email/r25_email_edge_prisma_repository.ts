import { createHash } from "node:crypto";
import { z } from "zod";
import type { AlcalenRole, GuardDecision } from "../../apps/api/v2/src/modules/alcalen/alcalen-auth";
import type { AlcalenBatch6PrismaClient } from "../../apps/api/v2/src/modules/alcalen/alcalen-prisma-types";
import {
  hmacSha256Hex,
  type TenantCircuitBreaker,
  type TenantTokenBucketLimiter,
  verifyHmacSignature,
} from "../../apps/api/v2/src/modules/alcalen/alcalen-resilience";
import {
  createAlcalenFeatureRouteHandlers,
  PrismaAlcalenStateRepository,
} from "../../apps/api/v2/src/modules/alcalen/alcalen-route-handler";

const FEATURE_ID = "R18-F26";
const EVENT_TYPE = "com.meridian.r18.r25_branded_email_edge_inbound_reply_pipe.v1";
const ROUTE_PATH = "/api/v2/alcalen/r25-branded-email-edge-inbound-reply-pipe";
const CONTRACT_VERSION = "contracts.mail.r25.v1";
const SLA_TARGET_ENQUEUE_MS = 120;

const mtaStsModeSchema = z.enum(["enforce", "testing", "none"]);
const r25EmailEdgeStatusSchema = z.enum(["ACTIVE", "BOUNCED", "DELIVERED", "DEGRADED_FALLBACK"]);

function sanitizeEmailSubject(subject: string): string {
  return subject.replace(/[\r\n]+/g, " ").trim();
}

const r25EmailEdgeCreateSchema = z
  .object({
    brandDomain: z
      .string()
      .toLowerCase()
      .min(3)
      .max(253)
      .regex(/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/),
    threadId: z.string().regex(/^[a-zA-Z0-9_-]{2,33}$/),
    fromAddress: z.string().email(),
    toAddress: z.string().email(),
    subject: z
      .string()
      .min(1)
      .max(250)
      .refine(
        (v) =>
          v.trim().length > 0 && Array.from(v).every((c) => c.charCodeAt(0) >= 32 && c.charCodeAt(0) !== 127),
        "Header contains invalid characters"
      )
      .transform(sanitizeEmailSubject),
    dkimSelector: z
      .string()
      .regex(/^[A-Za-z0-9_-]{1,63}$/)
      .default("alcalen-s1"),
    mtaStsMode: mtaStsModeSchema.default("enforce"),
    enqueueLatencyMs: z.number().min(0),
    idempotencyKey: z.string().min(4).optional(),
    relayNodes: z.array(z.string()).optional(),
    relayEdges: z.array(z.object({ from: z.string(), to: z.string() })).optional(),
  })
  .refine(
    (v) => v.fromAddress.split("@").at(-1)?.toLowerCase() === v.brandDomain,
    "Sender must match the brand domain"
  );

const r25EmailEdgeUpdateSchema = z.object({
  id: z.string().min(1),
  expectedVersion: z.number().int().min(1),
  status: z.enum(["ACTIVE", "DEGRADED_FALLBACK"]).optional(),
  enqueueLatencyMs: z.number().min(0).optional(),
});

type MtaStsMode = z.infer<typeof mtaStsModeSchema>;
type R25EmailEdgeStatus = z.infer<typeof r25EmailEdgeStatusSchema>;
type R25EmailEdgeCreateInput = z.infer<typeof r25EmailEdgeCreateSchema>;
type R25EmailEdgeUpdateInput = z.infer<typeof r25EmailEdgeUpdateSchema>;

interface InboundReplyTokenResult {
  threadId: string;
  brandDomain: string;
  hmacSignature: string;
  replyToAddress: string;
}

interface R25EmailEdgePrismaDeps {
  prisma: Pick<AlcalenBatch6PrismaClient, "alcalenCommsDeliveryLogF26" | "alcalenUsageLedger">;
  resolveAuth: (req: {
    headers: Record<string, string | string[] | undefined>;
    requestedTenantId?: string;
    requiredRoles?: readonly AlcalenRole[];
  }) => Promise<GuardDecision>;
  signingSecret: string;
  circuitBreaker?: TenantCircuitBreaker;
  rateLimiter?: TenantTokenBucketLimiter;
}

function signInboundReplyToken(params: {
  tenantId: string;
  threadId: string;
  brandDomain: string;
  signingSecret: string;
}): InboundReplyTokenResult {
  const canonical = JSON.stringify(["r25.inbound.v1", params.tenantId, params.threadId, params.brandDomain]);
  const hmacSignature = hmacSha256Hex(canonical, params.signingSecret).slice(0, 24);
  const replyToAddress = `reply+${params.threadId}.${hmacSignature}@${params.brandDomain}`;
  return {
    threadId: params.threadId,
    brandDomain: params.brandDomain,
    hmacSignature,
    replyToAddress,
  };
}

function verifyInboundReplyToken(params: {
  tenantId: string;
  threadId: string;
  brandDomain: string;
  hmacSignature: string;
  signingSecret: string;
}): boolean {
  const canonical = JSON.stringify(["r25.inbound.v1", params.tenantId, params.threadId, params.brandDomain]);
  const normalized = params.hmacSignature.trim().toLowerCase();
  if (normalized.length === 24) {
    const expectedFull = hmacSha256Hex(canonical, params.signingSecret);
    return verifyHmacSignature(canonical, normalized + expectedFull.slice(24), params.signingSecret);
  }
  return verifyHmacSignature(canonical, normalized, params.signingSecret);
}

function computeDkimHeaderDigest(params: {
  dkimSelector: string;
  brandDomain: string;
  fromAddress: string;
  toAddress: string;
  subject: string;
  signingSecret: string;
}): { canonicalHeaderDigest: string; dkimSignature: string } {
  const sanitizedSubject = sanitizeEmailSubject(params.subject);
  const canonicalHeaders = [
    `from:${params.fromAddress.toLowerCase()}`,
    `to:${params.toAddress.toLowerCase()}`,
    `subject:${sanitizedSubject}`,
    `d:${params.brandDomain.toLowerCase()}`,
    `s:${params.dkimSelector}`,
  ].join("\n");
  const canonicalHeaderDigest = createHash("sha256").update(canonicalHeaders, "utf8").digest("hex");
  const dkimSignature = hmacSha256Hex(
    `${params.dkimSelector}:${params.brandDomain}:${canonicalHeaderDigest}`,
    params.signingSecret
  );
  return { canonicalHeaderDigest, dkimSignature };
}

function resolveMtaStsTlsPolicy(mode: MtaStsMode): {
  mode: MtaStsMode;
  tlsEnforced: boolean;
  reportOnly: boolean;
  policyVersion: string;
} {
  if (mode === "enforce") {
    return { mode, tlsEnforced: true, reportOnly: false, policyVersion: "STSv1" };
  }
  if (mode === "testing") {
    return { mode, tlsEnforced: false, reportOnly: true, policyVersion: "STSv1" };
  }
  return { mode, tlsEnforced: false, reportOnly: false, policyVersion: "STSv1" };
}

function buildR25EmailEdgeManifest(
  input: R25EmailEdgeCreateInput,
  tenantId: string,
  signingSecret: string,
  degraded: boolean
): Record<string, unknown> {
  const sanitizedSubject = sanitizeEmailSubject(input.subject);
  const inboundReply = signInboundReplyToken({
    tenantId,
    threadId: input.threadId,
    brandDomain: input.brandDomain,
    signingSecret,
  });
  const dkim = computeDkimHeaderDigest({
    dkimSelector: input.dkimSelector,
    brandDomain: input.brandDomain,
    fromAddress: input.fromAddress,
    toAddress: input.toAddress,
    subject: sanitizedSubject,
    signingSecret,
  });
  const mtaSts = resolveMtaStsTlsPolicy(input.mtaStsMode);
  const slaCompliant = input.enqueueLatencyMs < SLA_TARGET_ENQUEUE_MS;

  return {
    featureId: FEATURE_ID,
    contractVersion: CONTRACT_VERSION,
    brandDomain: input.brandDomain,
    threadId: input.threadId,
    fromAddress: input.fromAddress,
    toAddress: input.toAddress,
    subject: sanitizedSubject,
    dkim: {
      selector: input.dkimSelector,
      algorithm: "hmac-sha256",
      canonicalHeaderDigest: dkim.canonicalHeaderDigest,
      signature: dkim.dkimSignature,
    },
    mtaSts,
    inboundReplyToken: inboundReply.replyToAddress,
    inboundReplyHmac: inboundReply.hmacSignature,
    enqueueLatencyMs: input.enqueueLatencyMs,
    slaTargetEnqueueMs: SLA_TARGET_ENQUEUE_MS,
    slaCompliant,
    degradedFallback: degraded,
  };
}

function createR25EmailEdgePrismaRouteHandlers(deps: R25EmailEdgePrismaDeps) {
  class LifecycleRepository extends PrismaAlcalenStateRepository {
    override async updateWithOptimisticLock(
      params: Parameters<PrismaAlcalenStateRepository["updateWithOptimisticLock"]>[0]
    ) {
      const row = await this.findActiveById(params.tenantId, params.id);
      if (!row) return { updated: false, reason: "NOT_FOUND" } as const;
      const conflict = { updated: false, reason: "VERSION_CONFLICT" } as const;
      if (row.version !== params.expectedVersion) return conflict;
      if (row.status === "DELIVERED" || row.status === "BOUNCED") return conflict;
      const latency = params.payload.enqueueLatencyMs;
      if (typeof latency === "number")
        return super.updateWithOptimisticLock({
          ...params,
          payload: { ...params.payload, slaCompliant: latency < SLA_TARGET_ENQUEUE_MS },
        });
      return super.updateWithOptimisticLock(params);
    }
  }
  const repository = new LifecycleRepository(
    FEATURE_ID,
    deps.prisma.alcalenCommsDeliveryLogF26,
    deps.prisma.alcalenUsageLedger
  );

  return createAlcalenFeatureRouteHandlers<R25EmailEdgeCreateInput, R25EmailEdgeUpdateInput>({
    featureId: FEATURE_ID,
    eventType: EVENT_TYPE,
    routePath: ROUTE_PATH,
    repository,
    resolveAuth: deps.resolveAuth,
    signingSecret: deps.signingSecret,
    createSchema: r25EmailEdgeCreateSchema,
    updateSchema: r25EmailEdgeUpdateSchema,
    circuitBreaker: deps.circuitBreaker,
    rateLimiter: deps.rateLimiter,
    extractDag: (input) =>
      input.relayNodes && input.relayEdges ? { nodes: input.relayNodes, edges: input.relayEdges } : null,
    computeDomainPayload: (input, actor, degraded) =>
      buildR25EmailEdgeManifest(input, actor.tenantId, deps.signingSecret, degraded),
  });
}

export {
  buildR25EmailEdgeManifest,
  CONTRACT_VERSION,
  createR25EmailEdgePrismaRouteHandlers,
  EVENT_TYPE,
  FEATURE_ID,
  mtaStsModeSchema,
  r25EmailEdgeCreateSchema,
  r25EmailEdgeStatusSchema,
  r25EmailEdgeUpdateSchema,
  resolveMtaStsTlsPolicy,
  ROUTE_PATH,
  signInboundReplyToken,
  SLA_TARGET_ENQUEUE_MS,
  verifyInboundReplyToken,
};
export type {
  InboundReplyTokenResult,
  MtaStsMode,
  R25EmailEdgeCreateInput,
  R25EmailEdgePrismaDeps,
  R25EmailEdgeStatus,
  R25EmailEdgeUpdateInput,
};
