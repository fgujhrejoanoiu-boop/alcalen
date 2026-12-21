import { createHash, createHmac } from "node:crypto";
import { z } from "zod";
import type { AlcalenRole, GuardDecision } from "../../apps/api/v2/src/modules/alcalen/alcalen-auth";
import { runtimeEnv } from "../../apps/api/v2/src/modules/alcalen/alcalen-env";
import type { AlcalenBatch12PrismaClient } from "../../apps/api/v2/src/modules/alcalen/alcalen-prisma-types";
import type {
  TenantCircuitBreaker,
  TenantTokenBucketLimiter,
} from "../../apps/api/v2/src/modules/alcalen/alcalen-resilience";
import {
  AlcalenDomainInvariantError,
  createAlcalenFeatureRouteHandlers,
  PrismaAlcalenStateRepository,
} from "../../apps/api/v2/src/modules/alcalen/alcalen-route-handler";

const preBookingNdaGateCreateSchema = z.object({
  bookingId: z.string().min(1).max(128),
  inviteeEmail: z.string().email().max(180),
  r33EnvelopeId: z.string().min(4).max(128),
  r04VaultArchiveRef: z.string().min(2).max(128).default("r04_nda_archive"),
  r35ComplianceTag: z.string().min(2).max(64).default("r35_pades_lta"),
  signedBeforeConfirm: z.boolean(),
  padesSignerCertificateThumbprint: z.string().min(8).max(128).optional(),
  dropOffDetected: z.boolean().default(false),
  idempotencyKey: z.string().min(4).optional(),
  gateNodes: z.array(z.string()).optional(),
  gateEdges: z.array(z.object({ from: z.string(), to: z.string() })).optional(),
});

const preBookingNdaGateUpdateSchema = z.object({
  id: z.string().min(1),
  expectedVersion: z.number().int().min(1),
  status: z.enum(["ACTIVE", "BLOCKED_UNSIGNED", "DEGRADED_FALLBACK"]).optional(),
  signedBeforeConfirm: z.never().optional(),
});

type PreBookingNdaGateCreateInput = z.infer<typeof preBookingNdaGateCreateSchema>;
type PreBookingNdaGateUpdateInput = z.infer<typeof preBookingNdaGateUpdateSchema>;

interface PreBookingNdaGatePrismaDeps {
  prisma: Pick<AlcalenBatch12PrismaClient, "alcalenPreBookingNdaGateF56" | "alcalenUsageLedger">;
  resolveAuth: (req: {
    headers: Record<string, string | string[] | undefined>;
    requestedTenantId?: string;
    requiredRoles?: readonly AlcalenRole[];
  }) => Promise<GuardDecision>;
  signingSecret: string;
  circuitBreaker?: TenantCircuitBreaker;
  rateLimiter?: TenantTokenBucketLimiter;
}

interface NdaGateEvaluation {
  bookingConfirmationAllowed: boolean;
  bookingConfirmationBlocked: boolean;
  signedIntake100Pct: boolean;
  mobileReflowSignActive: boolean;
  padesProofDigest: string | null;
}

function verifyApproval(tenantId: string, input: PreBookingNdaGateCreateInput) {
  try {
    const entries = z
      .array(
        z
          .object({
            tenantId: z.string(),
            bookingId: z.string(),
            email: z.string().email(),
            envelope: z.string(),
            thumbprint: z.string().min(8),
            expiresAt: z.string().datetime(),
          })
          .strict()
      )
      .parse(JSON.parse(runtimeEnv.ALCALEN_R33_APPROVALS ?? "[]"));
    const grants = entries.filter((g) => g.tenantId === tenantId && g.envelope === input.r33EnvelopeId);
    return (
      grants.length === 1 &&
      grants[0].bookingId === input.bookingId &&
      grants[0].email === input.inviteeEmail &&
      grants[0].thumbprint === input.padesSignerCertificateThumbprint &&
      Date.parse(grants[0].expiresAt) > Date.now()
    );
  } catch {
    return false;
  }
}
function evaluatePreBookingNdaGate(input: {
  verified?: boolean;
  tenantId: string;
  bookingId: string;
  r33EnvelopeId: string;
  signedBeforeConfirm: boolean;
  padesSignerCertificateThumbprint?: string;
  dropOffDetected: boolean;
}): NdaGateEvaluation {
  const hasSignedProof =
    input.verified === true &&
    input.signedBeforeConfirm &&
    typeof input.padesSignerCertificateThumbprint === "string" &&
    input.padesSignerCertificateThumbprint.length >= 8;

  const padesProofDigest = hasSignedProof
    ? createHash("sha256")
        .update(
          `${input.tenantId}|${input.bookingId}|${input.r33EnvelopeId}|${input.padesSignerCertificateThumbprint}`
        )
        .digest("hex")
    : null;

  return {
    bookingConfirmationAllowed: hasSignedProof,
    bookingConfirmationBlocked: !hasSignedProof,
    signedIntake100Pct: hasSignedProof,
    mobileReflowSignActive: input.dropOffDetected && !hasSignedProof,
    padesProofDigest,
  };
}

function createPreBookingNdaGatePrismaRouteHandlers(deps: PreBookingNdaGatePrismaDeps) {
  const repository = new PrismaAlcalenStateRepository(
    "R18-F56",
    deps.prisma.alcalenPreBookingNdaGateF56,
    deps.prisma.alcalenUsageLedger
  );

  return createAlcalenFeatureRouteHandlers<PreBookingNdaGateCreateInput, PreBookingNdaGateUpdateInput>({
    featureId: "R18-F56",
    eventType: "com.meridian.r18.r33_pre_booking_nda_consent_gate.v1",
    routePath: "/api/v2/alcalen/r33-pre-booking-nda-consent-gate",
    repository,
    resolveAuth: deps.resolveAuth,
    signingSecret: deps.signingSecret,
    createSchema: preBookingNdaGateCreateSchema,
    updateSchema: preBookingNdaGateUpdateSchema,
    circuitBreaker: deps.circuitBreaker,
    rateLimiter: deps.rateLimiter,
    extractDag: (input) =>
      input.gateNodes && input.gateEdges ? { nodes: input.gateNodes, edges: input.gateEdges } : null,
    computeDomainPayload: (input, actor, degraded) => {
      const verified = !degraded && verifyApproval(actor.tenantId, input);
      if (input.signedBeforeConfirm && !verified)
        throw new AlcalenDomainInvariantError(
          403,
          "NDA_UNVERIFIED",
          "An active verified agreement is required"
        );
      const evaluation = evaluatePreBookingNdaGate({
        verified,
        tenantId: actor.tenantId,
        bookingId: input.bookingId,
        r33EnvelopeId: input.r33EnvelopeId,
        signedBeforeConfirm: input.signedBeforeConfirm,
        padesSignerCertificateThumbprint: input.padesSignerCertificateThumbprint,
        dropOffDetected: input.dropOffDetected,
      });
      const canonical = `${actor.tenantId}|${input.bookingId}|${input.r33EnvelopeId}|${evaluation.bookingConfirmationAllowed}`;
      const consentAttestation = createHmac("sha256", deps.signingSecret).update(canonical).digest("hex");

      return {
        bookingId: input.bookingId,

        r33EnvelopeId: input.r33EnvelopeId,
        r04VaultArchiveRef: input.r04VaultArchiveRef,
        r35ComplianceTag: input.r35ComplianceTag,
        signedBeforeConfirm: input.signedBeforeConfirm,
        bookingConfirmationAllowed: evaluation.bookingConfirmationAllowed,
        bookingConfirmationBlocked: evaluation.bookingConfirmationBlocked,
        signedIntake100Pct: evaluation.signedIntake100Pct,
        mobileReflowSignActive: evaluation.mobileReflowSignActive,
        padesProofDigest: evaluation.padesProofDigest,
        consentAttestation,
      };
    },
  });
}

export {
  createPreBookingNdaGatePrismaRouteHandlers,
  evaluatePreBookingNdaGate,
  preBookingNdaGateCreateSchema,
  preBookingNdaGateUpdateSchema,
};
export type {
  NdaGateEvaluation,
  PreBookingNdaGateCreateInput,
  PreBookingNdaGatePrismaDeps,
  PreBookingNdaGateUpdateInput,
};
