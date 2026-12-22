import { createHmac } from "node:crypto";
import { z } from "zod";
import type { AlcalenRole, GuardDecision } from "../../apps/api/v2/src/modules/alcalen/alcalen-auth";
import { runtimeEnv } from "../../apps/api/v2/src/modules/alcalen/alcalen-env";
import type { AlcalenBatch1PrismaClient } from "../../apps/api/v2/src/modules/alcalen/alcalen-prisma-types";
import type {
  TenantCircuitBreaker,
  TenantTokenBucketLimiter,
} from "../../apps/api/v2/src/modules/alcalen/alcalen-resilience";
import {
  AlcalenDomainInvariantError,
  createAlcalenFeatureRouteHandlers,
  type PrismaAlcalenStateRepository,
} from "../../apps/api/v2/src/modules/alcalen/alcalen-route-handler";
import { ErasingStateRepository } from "../booking-holds/erase";

const hipaaSlotCreateSchema = z
  .object({
    clinicId: z.string().regex(/^[A-Za-z0-9_-]{2,128}$/),
    clinicianId: z.string().regex(/^[A-Za-z0-9_-]{2,128}$/),
    patientReference: z.string().trim().min(2).max(300),
    slotStartIso: z.string().datetime(),
    slotEndIso: z.string().datetime(),
    baaVerified: z.boolean(),
    phiMaskingLevel: z.enum(["STRICT_ZERO_PHI", "PSEUDONYMIZED"]),
    idempotencyKey: z.string().min(4).optional(),
    policyNodes: z.array(z.string()).optional(),
    policyEdges: z.array(z.object({ from: z.string(), to: z.string() }).strict()).optional(),
  })
  .strict()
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

const hipaaSlotUpdateSchema = z
  .object({
    id: z.string().min(1),
    expectedVersion: z.number().int().min(1),
    status: z.enum(["ACTIVE", "REVOKED", "DEGRADED_FALLBACK"]).optional(),
  })
  .strict();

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
  return createHmac("sha256", secret)
    .update(JSON.stringify(["clinical.patient.v1", tenantId, patientReference]), "utf8")
    .digest("hex");
}

const clinicalGrants = z.array(
  z
    .object({ tenantId: z.string().min(1), actorId: z.string().min(1), expiresAt: z.string().datetime() })
    .strict()
);
function canAccessClinical(
  tenantId: string,
  actorId: string,
  raw = runtimeEnv.ALCALEN_CLINICAL_GRANTS
): boolean {
  if (!raw) return false;
  try {
    const grants = clinicalGrants.parse(JSON.parse(raw));
    return grants.some(
      (g) => g.tenantId === tenantId && g.actorId === actorId && Date.parse(g.expiresAt) > Date.now()
    );
  } catch {
    return false;
  }
}
function createHipaaPrismaRouteHandlers(deps: HipaaPrismaDeps) {
  class DecisionRepository extends ErasingStateRepository {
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
            patientPseudonym: null,
            clinicianId: null,
            clinicId: null,
            slotStartIso: null,
            slotEndIso: null,
            baaVerified: false,
            auditChainDigest: null,
            calendarTitleMasked: null,
          },
        });
      return super.updateWithOptimisticLock(params);
    }
  }
  const repository = new DecisionRepository(
    "R18-F05",
    deps.prisma.alcalenCoreF05State,
    deps.prisma.alcalenUsageLedger
  );

  return createAlcalenFeatureRouteHandlers<HipaaSlotCreateInput, HipaaSlotUpdateInput>({
    featureId: "R18-F05",
    eventType: "com.meridian.r18.hipaa_safe_clinical_appointment_slots.v1",
    routePath: "/api/v2/alcalen/hipaa-safe-clinical-appointment-slots",
    repository,
    resolveAuth: async (request) => {
      const auth = await deps.resolveAuth({ ...request, requiredRoles: ["admin", "operator"] });
      if (!auth.ok) return auth;
      if (canAccessClinical(auth.actor.tenantId, auth.actor.actorId)) return auth;
      return {
        ok: false,
        status: 403,
        body: {
          error: { code: "FORBIDDEN_ROLE", message: "Clinical agreement or access grant unavailable" },
        },
        headers: auth.headers,
      };
    },
    signingSecret: deps.signingSecret,
    createSchema: hipaaSlotCreateSchema,
    updateSchema: hipaaSlotUpdateSchema,
    circuitBreaker: deps.circuitBreaker,
    rateLimiter: deps.rateLimiter,
    extractDag: (input) =>
      input.policyNodes && input.policyEdges ? { nodes: input.policyNodes, edges: input.policyEdges } : null,
    computeDomainPayload: (input, actor, degraded) => {
      if (!input.baaVerified) {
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
  canAccessClinical,
  createHipaaPrismaRouteHandlers,
  hipaaSlotCreateSchema,
  hipaaSlotUpdateSchema,
  pseudonymizePatientReference,
};
export type { HipaaPrismaDeps, HipaaSlotCreateInput, HipaaSlotUpdateInput };
