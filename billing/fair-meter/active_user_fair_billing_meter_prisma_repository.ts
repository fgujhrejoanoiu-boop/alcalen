import { createHash, createHmac } from "node:crypto";
import { z } from "zod";
import type { AlcalenRole, GuardDecision } from "../../apps/api/v2/src/modules/alcalen/alcalen-auth";
import type { AlcalenBatch15PrismaClient } from "../../apps/api/v2/src/modules/alcalen/alcalen-prisma-types";
import type {
  TenantCircuitBreaker,
  TenantTokenBucketLimiter,
} from "../../apps/api/v2/src/modules/alcalen/alcalen-resilience";
import {
  createAlcalenFeatureRouteHandlers,
  PrismaAlcalenStateRepository,
} from "../../apps/api/v2/src/modules/alcalen/alcalen-route-handler";

const activeUserFairBillingCreateSchema = z
  .object({
    billingPeriod: z.string().regex(/^\d{4}-(?:0[1-9]|1[0-2])$/),
    provisionedSeats: z.number().int().safe().min(1),
    activeHostSeats: z.number().int().min(0),
    inactiveAutoCreditEnabled: z.boolean().default(true),
    unitPriceCents: z.number().int().safe().min(0).default(1500),
    currency: z.enum(["USD", "EUR", "GBP"]).default("USD"),
    prorationDaysRatio: z.number().min(0.01).max(1).default(1),
    idempotencyKey: z.string().min(4).optional(),
    meterNodes: z.array(z.string()).optional(),
    meterEdges: z.array(z.object({ from: z.string(), to: z.string() })).optional(),
  })
  .refine(
    (v) =>
      v.activeHostSeats <= v.provisionedSeats && Number.isSafeInteger(v.provisionedSeats * v.unitPriceCents),
    "Invalid billing quantities"
  );
const activeUserFairBillingUpdateSchema = z.object({
  id: z.string().min(1),
  expectedVersion: z.number().int().min(1),
  status: z.enum(["ACTIVE", "FINALIZED", "CREDITED", "DISPUTED", "DEGRADED_FALLBACK"]).optional(),
  activeHostSeats: z.number().int().min(0).optional(),
});

type ActiveUserFairBillingCreateInput = z.infer<typeof activeUserFairBillingCreateSchema>;
type ActiveUserFairBillingUpdateInput = z.infer<typeof activeUserFairBillingUpdateSchema>;

interface ActiveUserFairBillingPrismaDeps {
  prisma: Pick<AlcalenBatch15PrismaClient, "alcalenActiveUserFairBillingF74" | "alcalenUsageLedger">;
  resolveAuth: (req: {
    headers: Record<string, string | string[] | undefined>;
    requestedTenantId?: string;
    requiredRoles?: readonly AlcalenRole[];
  }) => Promise<GuardDecision>;
  signingSecret: string;
  circuitBreaker?: TenantCircuitBreaker;
  rateLimiter?: TenantTokenBucketLimiter;
}

interface FairBillingInvoice {
  billableSeats: number;
  grossAmountCents: number;
  fairCreditCents: number;
  netBillableCents: number;
  meterDigest: string;
  billingAttestationSignature: string;
}

function computeFairBillingInvoice(
  tenantId: string,
  input: ActiveUserFairBillingCreateInput,
  signingSecret: string
): FairBillingInvoice {
  const billableSeats = input.inactiveAutoCreditEnabled
    ? Math.min(input.provisionedSeats, input.activeHostSeats)
    : input.provisionedSeats;

  const grossAmountCents = Math.round(
    input.provisionedSeats * input.unitPriceCents * input.prorationDaysRatio
  );
  const netBillableCents = Math.round(billableSeats * input.unitPriceCents * input.prorationDaysRatio);
  const fairCreditCents = Math.max(0, grossAmountCents - netBillableCents);

  const canonical = `${tenantId}|${input.billingPeriod}|${input.provisionedSeats}|${input.activeHostSeats}|${billableSeats}|${grossAmountCents}|${fairCreditCents}|${netBillableCents}|${input.currency}|${input.prorationDaysRatio}`;
  const meterDigest = createHash("sha256").update(canonical).digest("hex");
  const billingAttestationSignature = createHmac("sha256", signingSecret).update(meterDigest).digest("hex");

  return {
    billableSeats,
    grossAmountCents,
    fairCreditCents,
    netBillableCents,
    meterDigest,
    billingAttestationSignature,
  };
}

function buildActiveUserFairBillingPayload(
  input: ActiveUserFairBillingCreateInput,
  tenantId: string,
  signingSecret: string,
  degraded: boolean
): Record<string, unknown> {
  const invoice = computeFairBillingInvoice(tenantId, input, signingSecret);
  return {
    contractVersion: "internal.core.v1",
    featureId: "R18-F74",
    billingPeriod: input.billingPeriod,
    provisionedSeats: input.provisionedSeats,
    activeHostSeats: input.activeHostSeats,
    inactiveAutoCreditEnabled: input.inactiveAutoCreditEnabled,
    unitPriceCents: input.unitPriceCents,
    currency: input.currency,
    prorationDaysRatio: input.prorationDaysRatio,
    billableSeats: invoice.billableSeats,
    grossAmountCents: invoice.grossAmountCents,
    fairCreditCents: invoice.fairCreditCents,
    netBillableCents: invoice.netBillableCents,
    meterDigest: invoice.meterDigest,
    billingAttestationSignature: invoice.billingAttestationSignature,
    degradedFallback: degraded,
  };
}

function createActiveUserFairBillingPrismaRouteHandlers(deps: ActiveUserFairBillingPrismaDeps) {
  class SnapshotRepository extends PrismaAlcalenStateRepository {
    override async updateWithOptimisticLock(
      params: Parameters<PrismaAlcalenStateRepository["updateWithOptimisticLock"]>[0]
    ) {
      const current = await this.findActiveById(params.tenantId, params.id);
      if (!current) return { updated: false, reason: "NOT_FOUND" } as const;
      const conflict = { updated: false, reason: "VERSION_CONFLICT" } as const;
      if (current.version !== params.expectedVersion) return conflict;
      const prior = JSON.parse(current.payloadJson);
      const merged = activeUserFairBillingCreateSchema.safeParse({ ...prior, ...params.payload });
      if (!merged.success) return conflict;
      const input = merged.data;
      if (current.status === "FINALIZED" || current.status === "DISPUTED") {
        if (
          params.payload.activeHostSeats !== undefined ||
          params.status !== "DISPUTED" ||
          current.status === "DISPUTED"
        )
          return conflict;
      }
      const payload = buildActiveUserFairBillingPayload(
        input,
        params.tenantId,
        deps.signingSecret,
        prior.degradedFallback === true
      );
      return super.updateWithOptimisticLock({ ...params, payload });
    }
  }
  const repository = new SnapshotRepository(
    "R18-F74",
    deps.prisma.alcalenActiveUserFairBillingF74,
    deps.prisma.alcalenUsageLedger
  );

  return createAlcalenFeatureRouteHandlers({
    featureId: "R18-F74",
    eventType: "com.meridian.r18.active_user_fair_billing_meter.v1",
    routePath: "/api/v2/alcalen/active-user-fair-billing-meter",
    repository,
    resolveAuth: deps.resolveAuth,
    signingSecret: deps.signingSecret,
    createSchema: activeUserFairBillingCreateSchema,
    updateSchema: activeUserFairBillingUpdateSchema,
    circuitBreaker: deps.circuitBreaker,
    rateLimiter: deps.rateLimiter,
    extractDag: (input) =>
      input.meterNodes && input.meterEdges ? { nodes: input.meterNodes, edges: input.meterEdges } : null,
    computeDomainPayload: (input, actor, degraded) =>
      buildActiveUserFairBillingPayload(input, actor.tenantId, deps.signingSecret, degraded),
  });
}

export {
  activeUserFairBillingCreateSchema,
  activeUserFairBillingUpdateSchema,
  computeFairBillingInvoice,
  createActiveUserFairBillingPrismaRouteHandlers,
};
export type {
  ActiveUserFairBillingCreateInput,
  ActiveUserFairBillingPrismaDeps,
  ActiveUserFairBillingUpdateInput,
  FairBillingInvoice,
};
