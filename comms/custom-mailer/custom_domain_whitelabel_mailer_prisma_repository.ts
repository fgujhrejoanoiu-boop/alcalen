import { createCipheriv, createHash, createHmac, randomBytes } from "node:crypto";
import { Resolver } from "node:dns/promises";
import { z } from "zod";
import type { AlcalenRole, GuardDecision } from "../../apps/api/v2/src/modules/alcalen/alcalen-auth";
import type { AlcalenBatch14PrismaClient } from "../../apps/api/v2/src/modules/alcalen/alcalen-prisma-types";
import type {
  TenantCircuitBreaker,
  TenantTokenBucketLimiter,
} from "../../apps/api/v2/src/modules/alcalen/alcalen-resilience";
import { deriveHkdfKey } from "../../apps/api/v2/src/modules/alcalen/alcalen-resilience";
import {
  createAlcalenFeatureRouteHandlers,
  PrismaAlcalenStateRepository,
} from "../../apps/api/v2/src/modules/alcalen/alcalen-route-handler";

const customDomainMailerCreateSchema = z
  .object({
    bookingDomain: z
      .string()
      .toLowerCase()
      .max(243)
      .regex(/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/),
    senderEmail: z.string().email(),
    dkimSelector: z
      .string()
      .regex(/^[a-zA-Z0-9_-]{2,63}$/)
      .default("alcalen1"),
    spfVerified: z.boolean(),
    dkimVerified: z.boolean(),
    dmarcPolicy: z.enum(["none", "quarantine", "reject"]).default("reject"),
    tlsCertificateStatus: z.enum(["PROVISIONING", "ISSUED", "EXPIRED"]).default("PROVISIONING"),
    smtpApiKeySecret: z.string().min(8).optional(),
    idempotencyKey: z.string().min(4).optional(),
    dnsNodes: z.array(z.string()).optional(),
    dnsEdges: z.array(z.object({ from: z.string(), to: z.string() })).optional(),
  })
  .refine((v) => {
    const host = v.senderEmail.split("@").at(-1)?.toLowerCase();
    return !!host && host.includes(".") && (v.bookingDomain === host || v.bookingDomain.endsWith("." + host));
  }, "Unrelated sender domain");
const customDomainMailerUpdateSchema = z.object({
  id: z.string().min(1),
  expectedVersion: z.number().int().min(1),
  status: z.enum(["ACTIVE", "PENDING_DNS", "SUSPENDED", "DEGRADED_FALLBACK"]).optional(),
  dkimVerified: z.never().optional(),
  verifyOwnership: z.literal(true).optional(),
});

type CustomDomainMailerCreateInput = z.infer<typeof customDomainMailerCreateSchema>;
type CustomDomainMailerUpdateInput = z.infer<typeof customDomainMailerUpdateSchema>;

interface CustomDomainMailerPrismaDeps {
  prisma: Pick<AlcalenBatch14PrismaClient, "alcalenCustomDomainMailerF70" | "alcalenUsageLedger">;
  resolveAuth: (req: {
    headers: Record<string, string | string[] | undefined>;
    requestedTenantId?: string;
    requiredRoles?: readonly AlcalenRole[];
  }) => Promise<GuardDecision>;
  signingSecret: string;
  circuitBreaker?: TenantCircuitBreaker;
  rateLimiter?: TenantTokenBucketLimiter;
}

interface SmtpApiKeyEncryptedEnvelope {
  algorithm: "aes-256-gcm";
  ivHex: string;
  authTagHex: string;
  ciphertextHex: string;
}

interface CustomDomainMailerHealthEvaluation {
  deliverabilityReady: boolean;
  smtpSecretHash: string | null;
  smtpApiKeyEncryptedEnvelope: SmtpApiKeyEncryptedEnvelope | null;
  domainConfigDigest: string;
  dnsAttestationSignature: string;
}

function evaluateCustomDomainMailerHealth(
  tenantId: string,
  input: CustomDomainMailerCreateInput,
  signingSecret: string
): CustomDomainMailerHealthEvaluation {
  const deliverabilityReady =
    input.spfVerified &&
    input.dkimVerified &&
    input.dmarcPolicy !== "none" &&
    input.tlsCertificateStatus === "ISSUED";
  const smtpSecretHash = input.smtpApiKeySecret
    ? createHmac("sha256", signingSecret).update(`${tenantId}|${input.smtpApiKeySecret}`).digest("hex")
    : null;
  let smtpApiKeyEncryptedEnvelope: SmtpApiKeyEncryptedEnvelope | null = null;
  if (input.smtpApiKeySecret) {
    const key = deriveHkdfKey(
      signingSecret,
      `${tenantId}:${input.bookingDomain.toLowerCase()}`,
      "alcalen-r18-f70-smtp-aes256gcm",
      32
    );
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", key, iv);
    const ciphertext = Buffer.concat([cipher.update(input.smtpApiKeySecret, "utf8"), cipher.final()]);
    const authTag = cipher.getAuthTag();
    smtpApiKeyEncryptedEnvelope = {
      algorithm: "aes-256-gcm",
      ivHex: iv.toString("hex"),
      authTagHex: authTag.toString("hex"),
      ciphertextHex: ciphertext.toString("hex"),
    };
  }

  const canonical = `${tenantId}|${input.bookingDomain.toLowerCase()}|${input.senderEmail.toLowerCase()}|${input.dkimSelector}|${String(input.spfVerified)}|${String(input.dkimVerified)}|${input.dmarcPolicy}|${input.tlsCertificateStatus}|${smtpSecretHash ?? "none"}`;
  const domainConfigDigest = createHash("sha256").update(canonical).digest("hex");
  const dnsAttestationSignature = createHmac("sha256", signingSecret)
    .update(domainConfigDigest)
    .digest("hex");

  return {
    deliverabilityReady,
    smtpSecretHash,
    smtpApiKeyEncryptedEnvelope,
    domainConfigDigest,
    dnsAttestationSignature,
  };
}

function challengeHosts(bookingDomain: string, senderEmail: string) {
  const host = senderEmail.slice(senderEmail.lastIndexOf("@") + 1).toLowerCase();
  return Array.from(new Set([bookingDomain.toLowerCase(), host])).map((name) => "_alcalen." + name);
}
async function checkOwnership(names: string[], value: string) {
  const resolver = new Resolver({ timeout: 1000, tries: 1 });
  const matches = await Promise.all(
    names.map(async (name) => {
      try {
        const records = await resolver.resolveTxt(name + ".");
        return records.some((record) => record.join("") === value);
      } catch (error) {
        if (
          error &&
          typeof error === "object" &&
          "code" in error &&
          (error.code === "ENODATA" || error.code === "ENOTFOUND")
        )
          return false;
        throw error;
      }
    })
  );
  return matches.every(Boolean);
}
function buildCustomDomainMailerPayload(
  input: CustomDomainMailerCreateInput,
  tenantId: string,
  signingSecret: string,
  degraded: boolean
): Record<string, unknown> {
  const evaluation = evaluateCustomDomainMailerHealth(tenantId, input, signingSecret);
  return {
    contractVersion: "internal.core.v1",
    featureId: "R18-F70",
    bookingDomain: input.bookingDomain.toLowerCase(),
    senderEmail: input.senderEmail.toLowerCase(),
    dkimSelector: input.dkimSelector,
    spfVerified: false,
    dkimVerified: false,
    dmarcPolicy: input.dmarcPolicy,
    tlsCertificateStatus: "PROVISIONING",
    deliverabilityReady: false,
    ownershipNames: challengeHosts(input.bookingDomain, input.senderEmail),
    ownershipChallenge: "alcalen-verification=" + randomBytes(32).toString("hex"),
    ownershipCheckedAt: null,
    ownershipExpiresAt: null,
    smtpSecretHash: evaluation.smtpSecretHash,
    smtpApiKeyEncryptedEnvelope: evaluation.smtpApiKeyEncryptedEnvelope,
    domainConfigDigest: evaluation.domainConfigDigest,
    dnsAttestationSignature: null,
    degradedFallback: degraded,
  };
}

function createCustomDomainMailerPrismaRouteHandlers(deps: CustomDomainMailerPrismaDeps) {
  class DomainRepository extends PrismaAlcalenStateRepository {
    override async updateWithOptimisticLock(
      params: Parameters<PrismaAlcalenStateRepository["updateWithOptimisticLock"]>[0]
    ) {
      const row = await this.findActiveById(params.tenantId, params.id);
      if (!row) return { updated: false, reason: "NOT_FOUND" } as const;
      const conflict = { updated: false, reason: "VERSION_CONFLICT" } as const;
      if (row.version !== params.expectedVersion || row.status === "SUSPENDED") return conflict;
      const pending = {
        deliverabilityReady: false,
        dnsAttestationSignature: null,
        ownershipCheckedAt: null,
        ownershipExpiresAt: null,
        spfVerified: false,
        dkimVerified: false,
        tlsCertificateStatus: "PROVISIONING",
      };
      if (params.status === "SUSPENDED")
        return super.updateWithOptimisticLock({
          ...params,
          payload: {
            ...pending,
            ownershipChallenge: null,
            smtpApiKeyEncryptedEnvelope: null,
            smtpSecretHash: null,
          },
        });
      const previous = JSON.parse(row.payloadJson);
      if (params.payload.verifyOwnership !== true) {
        if (params.status === "ACTIVE" && row.status !== "ACTIVE") return conflict;
        return super.updateWithOptimisticLock({ ...params, payload: pending });
      }
      if (!previous.ownershipChallenge || params.status === "DEGRADED_FALLBACK") return conflict;
      const names = challengeHosts(previous.bookingDomain, previous.senderEmail);
      const verified = await checkOwnership(names, previous.ownershipChallenge);
      const checked = Date.now();
      const ownershipCheckedAt = new Date(checked).toISOString();
      const ownershipExpiresAt = verified ? new Date(checked + 900000).toISOString() : null;
      const statement = JSON.stringify([
        "domain-control.v1",
        params.tenantId,
        row.id,
        names,
        previous.ownershipChallenge,
        ownershipCheckedAt,
        ownershipExpiresAt,
      ]);
      const dnsAttestationSignature = verified
        ? createHmac("sha256", deps.signingSecret).update(statement).digest("hex")
        : null;
      return super.updateWithOptimisticLock({
        ...params,
        status: "PENDING_DNS",
        payload: { ...pending, ownershipCheckedAt, ownershipExpiresAt, dnsAttestationSignature },
      });
    }
  }
  const repository = new DomainRepository(
    "R18-F70",
    deps.prisma.alcalenCustomDomainMailerF70,
    deps.prisma.alcalenUsageLedger
  );

  return createAlcalenFeatureRouteHandlers({
    featureId: "R18-F70",
    eventType: "com.meridian.r18.custom_domain_white_label_mailer.v1",
    routePath: "/api/v2/alcalen/custom-domain-white-label-mailer",
    repository,
    resolveAuth: deps.resolveAuth,
    signingSecret: deps.signingSecret,
    createSchema: customDomainMailerCreateSchema,
    updateSchema: customDomainMailerUpdateSchema,
    circuitBreaker: deps.circuitBreaker,
    rateLimiter: deps.rateLimiter,
    extractDag: (input) =>
      input.dnsNodes && input.dnsEdges ? { nodes: input.dnsNodes, edges: input.dnsEdges } : null,
    computeDomainPayload: (input, actor, degraded) =>
      buildCustomDomainMailerPayload(input, actor.tenantId, deps.signingSecret, degraded),
  });
}

export {
  createCustomDomainMailerPrismaRouteHandlers,
  customDomainMailerCreateSchema,
  customDomainMailerUpdateSchema,
  evaluateCustomDomainMailerHealth,
};
export type {
  CustomDomainMailerCreateInput,
  CustomDomainMailerHealthEvaluation,
  CustomDomainMailerPrismaDeps,
  CustomDomainMailerUpdateInput,
  SmtpApiKeyEncryptedEnvelope,
};
