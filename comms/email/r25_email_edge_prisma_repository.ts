import { createHash, createPrivateKey } from "node:crypto";
import { createTransport } from "nodemailer";
import { z } from "zod";
import type { AlcalenRole, GuardDecision } from "../../apps/api/v2/src/modules/alcalen/alcalen-auth";
import { runtimeEnv } from "../../apps/api/v2/src/modules/alcalen/alcalen-env";
import type { AlcalenBatch6PrismaClient } from "../../apps/api/v2/src/modules/alcalen/alcalen-prisma-types";
import {
  hmacSha256Hex,
  type TenantCircuitBreaker,
  type TenantTokenBucketLimiter,
  verifyHmacSignature,
} from "../../apps/api/v2/src/modules/alcalen/alcalen-resilience";
import {
  AlcalenDomainInvariantError,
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
    messageText: z.string().trim().min(1).max(32768).optional(),
    privateKey: z.never().optional(),
    dkimPrivateKey: z.never().optional(),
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
      signed: false,
      canonicalHeaderDigest: dkim.canonicalHeaderDigest,
      signature: dkim.dkimSignature,
    },
    deliveryState: "HEADER_PREVIEW",
    transmitted: false,
    mtaSts,
    inboundReplyToken: inboundReply.replyToAddress,
    inboundReplyHmac: inboundReply.hmacSignature,
    enqueueLatencyMs: input.enqueueLatencyMs,
    slaTargetEnqueueMs: SLA_TARGET_ENQUEUE_MS,
    slaCompliant,
    degradedFallback: degraded,
  };
}

const signers = z.array(
  z
    .object({
      tenantId: z.string().min(1),
      fromAddress: z.string().email(),
      selector: z.string().regex(/^[A-Za-z0-9_-]{1,63}$/),
      privateKey: z.string().min(1),
    })
    .strict()
);
function signerFor(tenantId: string, input: R25EmailEdgeCreateInput) {
  let matches: z.infer<typeof signers>;
  try {
    const entries = signers.parse(JSON.parse(runtimeEnv.ALCALEN_R25_SIGNERS ?? ""));
    matches = entries.filter((e) => e.fromAddress === input.fromAddress && e.selector === input.dkimSelector);
  } catch {
    throw new AlcalenDomainInvariantError(503, "MAIL_CONFIG_INVALID", "Email signing is unavailable");
  }
  if (matches.length !== 1 || matches[0].tenantId !== tenantId || input.mtaStsMode !== "enforce")
    throw new AlcalenDomainInvariantError(
      403,
      "SENDER_UNAVAILABLE",
      "Select an authorized sender and enforced TLS policy"
    );
  return matches[0];
}
async function prepareEmail(
  input: R25EmailEdgeCreateInput,
  tenantId: string,
  payload: Record<string, unknown>
) {
  if (!input.messageText) return payload;
  const signer = signerFor(tenantId, input);
  try {
    const key = createPrivateKey(signer.privateKey);
    if (key.asymmetricKeyType !== "rsa" || (key.asymmetricKeyDetails?.modulusLength ?? 0) < 2048)
      throw Error("Invalid RSA key");
    const transport = createTransport({
      streamTransport: true,
      buffer: true,
      newline: "windows",
      disableFileAccess: true,
      disableUrlAccess: true,
      dkim: {
        domainName: input.brandDomain,
        keySelector: signer.selector,
        privateKey: signer.privateKey,
        hashAlgo: "sha256",
        cacheDir: false,
      },
    });
    const { message } = await transport.sendMail({
      from: input.fromAddress,
      to: input.toAddress,
      replyTo: String(payload.inboundReplyToken),
      subject: input.subject,
      text: input.messageText,
    });
    if (!Buffer.isBuffer(message)) throw Error("No buffered envelope");
    const header = message
      .toString("utf8")
      .split("\r\n\r\n", 1)[0]
      .replace(/\r\n[ \t]+/g, " ")
      .split("\r\n")
      .find((line) => line.startsWith("DKIM-Signature:"));
    if (
      !header ||
      !header.includes("a=rsa-sha256;") ||
      !header.includes("d=" + input.brandDomain + ";") ||
      !header.includes("s=" + signer.selector + ";") ||
      !header.includes("b=")
    )
      throw Error("Missing signature");
    return {
      ...payload,
      deliveryState: "SIGNED_PREVIEW",
      dkim: {
        signed: true,
        algorithm: "rsa-sha256",
        selector: signer.selector,
        mimeSha256: createHash("sha256").update(message).digest("hex"),
      },
    };
  } catch {
    throw new AlcalenDomainInvariantError(503, "MAIL_SIGNING_FAILED", "Message signing failed");
  }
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
    computeDomainPayload: (input, actor, degraded) => {
      if (input.messageText) signerFor(actor.tenantId, input);
      return buildR25EmailEdgeManifest(input, actor.tenantId, deps.signingSecret, degraded);
    },
    prepareCreate: (input, actor, payload) => prepareEmail(input, actor.tenantId, payload),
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
