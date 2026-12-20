import { createHmac } from "node:crypto";
import { z } from "zod";
import type { AlcalenRole, GuardDecision } from "../../apps/api/v2/src/modules/alcalen/alcalen-auth";
import type { AlcalenBatch1PrismaClient } from "../../apps/api/v2/src/modules/alcalen/alcalen-prisma-types";
import type {
  TenantCircuitBreaker,
  TenantTokenBucketLimiter,
} from "../../apps/api/v2/src/modules/alcalen/alcalen-resilience";
import {
  AlcalenDomainInvariantError,
  createAlcalenFeatureRouteHandlers,
  PrismaAlcalenStateRepository,
} from "../../apps/api/v2/src/modules/alcalen/alcalen-route-handler";

const hipaaSlotCreateSchema = z
  .object({
    clinicId: z.string().min(2),
    clinicianId: z.string().min(2),
    patientReference: z.string().min(2),
    slotStartIso: z.string().datetime(),
    slotEndIso: z.string().datetime(),
    baaVerified: z.boolean(),
    phiMaskingLevel: z.enum(["STRICT_ZERO_PHI", "PSEUDONYMIZED"]),
    idempotencyKey: z.string().min(4).optional(),
    policyNodes: z.array(z.string()).optional(),
    policyEdges: z.array(z.object({ from: z.string(), to: z.string() })).optional(),
  })
  .superRefine((data, ctx) => {
    const startMs = Date.parse(data.slotStartIso);
    const endMs = Date.parse(data.slotEndIso);
    if (!Number.isNaN(startMs) && !Number.isNaN(endMs) && endMs <= startMs) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["slotEndIso"],
        message: "slotEndIso must be strictly after slotStartIso",
      });
    }
  });

const hipaaSlotUpdateSchema = z.object({
  id: z.string().min(1),
  expectedVersion: z.number().int().min(1),
  status: z.enum(["ACTIVE", "LOCKED_CLINICAL", "REVOKED", "DEGRADED_FALLBACK"]).optional(),
  baaVerified: z.boolean().optional(),
});

type HipaaSlotCreateInput = z.infer<typeof hipaaSlotCreateSchema>;
type HipaaSlotUpdateInput = z.infer<typeof hipaaSlotUpdateSchema>;

interface HipaaPrismaDeps {
  prisma: Pick<AlcalenBatch1PrismaClient, "alcalenCoreF05State" | "alcalenUsageLedger">;
  resolveAuth: (req: {
    headers: Record<string, string | string[] | undefined>;
    requestedTenantId?: string;
    requiredRoles?: readonly AlcalenRole[];
  }) => Promise<GuardDecision>;
  signingSecret: string;
  circuitBreaker?: TenantCircuitBreaker;
  rateLimiter?: TenantTokenBucketLimiter;
}

function pseudonymizePatientReference(tenantId: string, patientReference: string, secret: string): string {
  return createHmac("sha256", secret).update(`${tenantId}:${patientReference}`, "utf8").digest("hex");
}

function createHipaaPrismaRouteHandlers(deps: HipaaPrismaDeps) {
  const repository = new PrismaAlcalenStateRepository(
    "R18-F05",
    deps.prisma.alcalenCoreF05State,
    deps.prisma.alcalenUsageLedger
  );

  return createAlcalenFeatureRouteHandlers<HipaaSlotCreateInput, HipaaSlotUpdateInput>({
    featureId: "R18-F05",
    eventType: "com.meridian.r18.hipaa_safe_clinical_appointment_slots.v1",
    routePath: "/api/v2/alcalen/hipaa-safe-clinical-appointment-slots",
    repository,
    resolveAuth: deps.resolveAuth,
    signingSecret: deps.signingSecret,
    createSchema: hipaaSlotCreateSchema,
    updateSchema: hipaaSlotUpdateSchema,
    circuitBreaker: deps.circuitBreaker,
    rateLimiter: deps.rateLimiter,
    extractDag: (input) =>
      input.policyNodes && input.policyEdges ? { nodes: input.policyNodes, edges: input.policyEdges } : null,
    computeDomainPayload: (input, actor, degraded) => {
      if (!input.baaVerified && !degraded) {
        throw new AlcalenDomainInvariantError(
          403,
          "BAA_NOT_VERIFIED",
          "HIPAA clinical slot requires verified BAA"
        );
      }

      // Never persist raw patientReference in payloadJson — always HMAC-SHA256 pseudonymize
      const patientPseudonym = pseudonymizePatientReference(
        actor.tenantId,
        input.patientReference,
        deps.signingSecret
      );
      const calendarTitleMasked =
        input.phiMaskingLevel === "STRICT_ZERO_PHI"
          ? "Clinical Consultation (Reserved)"
          : `Clinical Slot #${patientPseudonym.slice(0, 8)}`;
      const auditChainDigest = createHmac("sha256", deps.signingSecret)
        .update(
          `${actor.tenantId}:${input.clinicId}:${input.clinicianId}:${patientPseudonym}:${input.slotStartIso}`
        )
        .digest("hex");

      return {
        clinicId: input.clinicId,
        clinicianId: input.clinicianId,
        patientPseudonym,
        slotStartIso: input.slotStartIso,
        slotEndIso: input.slotEndIso,
        baaVerified: input.baaVerified,
        phiMaskingLevel: input.phiMaskingLevel,
        calendarTitleMasked,
        auditChainDigest,
        degradedFallback: degraded,
      };
    },
  });
}

export {
  createHipaaPrismaRouteHandlers,
  hipaaSlotCreateSchema,
  hipaaSlotUpdateSchema,
  pseudonymizePatientReference,
};
export type { HipaaPrismaDeps, HipaaSlotCreateInput, HipaaSlotUpdateInput };
