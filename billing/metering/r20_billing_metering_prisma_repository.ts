import { createHash } from "node:crypto";
import type { PrismaTransaction } from "@calcom/prisma";
import { z } from "zod";
import type { AlcalenRole, GuardDecision } from "../../apps/api/v2/src/modules/alcalen/alcalen-auth";
import type { AlcalenBatch4PrismaClient } from "../../apps/api/v2/src/modules/alcalen/alcalen-prisma-types";
import type {
  TenantCircuitBreaker,
  TenantTokenBucketLimiter,
} from "../../apps/api/v2/src/modules/alcalen/alcalen-resilience";
import {
  AlcalenDomainInvariantError,
  createAlcalenFeatureRouteHandlers,
  PrismaAlcalenStateRepository,
} from "../../apps/api/v2/src/modules/alcalen/alcalen-route-handler";
import { measureLedger, windowSchema } from "./ledger";

const previewReading = z.object({
  planTier: z.enum(["FREE", "PRO", "TEAM", "ENTERPRISE"]),
  billingWindow: windowSchema,
  source: z.literal("preview").default("preview"),
  meterName: z.string().min(2).max(128),
  includedUnits: z.number().int().min(0).max(1e9),
  consumedUnits: z.number().int().min(0).max(1e9),
  overageUnitPriceCents: z.number().int().min(0).max(1e6).default(5),
  stripeCustomerId: z.string().min(4).optional(),
  idempotencyKey: z.string().min(4).optional(),
  billingNodes: z.array(z.string()).optional(),
  billingEdges: z.array(z.object({ from: z.string(), to: z.string() })).optional(),
});

const ledgerReading = previewReading
  .pick({
    billingWindow: true,
    meterName: true,
    idempotencyKey: true,
    billingEdges: true,
    billingNodes: true,
  })
  .extend({ source: z.literal("ledger") });
const billingMeteringCreateSchema = z.union([ledgerReading, previewReading]);

const billingMeteringUpdateSchema = z.object({
  id: z.string().min(1),
  expectedVersion: z.number().int().min(1),
  status: z.enum(["ACTIVE", "DEGRADED_FALLBACK"]).optional(),
  consumedUnits: z.never().optional(),
});

type BillingMeteringCreateInput = z.infer<typeof billingMeteringCreateSchema>;
type BillingMeteringUpdateInput = z.infer<typeof billingMeteringUpdateSchema>;

interface BillingMeteringPrismaDeps {
  transaction?: PrismaTransaction;
  prisma: Pick<AlcalenBatch4PrismaClient, "alcalenBillingEntitlementF20" | "alcalenUsageLedger">;
  resolveAuth: (req: {
    headers: Record<string, string | string[] | undefined>;
    requestedTenantId?: string;
    requiredRoles?: readonly AlcalenRole[];
  }) => Promise<GuardDecision>;
  signingSecret: string;
  circuitBreaker?: TenantCircuitBreaker;
  rateLimiter?: TenantTokenBucketLimiter;
}

function evaluateUsageEntitlement(
  input: Pick<
    z.infer<typeof previewReading>,
    "planTier" | "consumedUnits" | "includedUnits" | "overageUnitPriceCents"
  >
): {
  overageUnits: number;
  overageCents: number;
  entitlementState: "WITHIN_QUOTA" | "OVERAGE_BILLABLE" | "HARD_CAP_FREE";
} {
  const overageUnits = Math.max(0, input.consumedUnits - input.includedUnits);
  const overageCents = input.planTier === "FREE" ? 0 : overageUnits * input.overageUnitPriceCents;
  if (!Number.isSafeInteger(overageCents)) throw new RangeError("Meter exceeds safe cents");
  let entitlementState: "WITHIN_QUOTA" | "OVERAGE_BILLABLE" | "HARD_CAP_FREE" = "WITHIN_QUOTA";
  if (overageUnits > 0) {
    if (input.planTier === "FREE") {
      entitlementState = "HARD_CAP_FREE";
    } else {
      entitlementState = "OVERAGE_BILLABLE";
    }
  }
  return { overageUnits, overageCents, entitlementState };
}

function createBillingMeteringPrismaRouteHandlers(deps: BillingMeteringPrismaDeps) {
  class EntitlementRepository extends PrismaAlcalenStateRepository {
    override async createOrDeduplicate(
      params: Parameters<PrismaAlcalenStateRepository["createOrDeduplicate"]>[0]
    ) {
      const out = await super.createOrDeduplicate(params);
      if (out.deduplicated && params.prepare && JSON.parse(out.record.payloadJson).source === "ledger") {
        const previous = JSON.parse(out.record.payloadJson);
        const current = await params.prepare();
        if (
          previous.planTier !== current.planTier ||
          previous.includedUnits !== current.includedUnits ||
          previous.overageUnitPriceCents !== current.overageUnitPriceCents
        )
          throw new AlcalenDomainInvariantError(
            409,
            "METER_POLICY_CHANGED",
            "Plan changed. Request a fresh measurement."
          );
      }
      return out;
    }
  }
  const repository = new EntitlementRepository(
    "R18-F20",
    deps.prisma.alcalenBillingEntitlementF20,
    deps.prisma.alcalenUsageLedger
  );

  return createAlcalenFeatureRouteHandlers<BillingMeteringCreateInput, BillingMeteringUpdateInput>({
    featureId: "R18-F20",
    eventType: "com.meridian.r18.stripe_usage_metering_self_serve_billing.v1",
    routePath: "/api/v2/alcalen/stripe-usage-metering-self-serve-billing",
    repository,
    resolveAuth: deps.resolveAuth,
    signingSecret: deps.signingSecret,
    createSchema: billingMeteringCreateSchema,
    updateSchema: billingMeteringUpdateSchema,
    circuitBreaker: deps.circuitBreaker,
    rateLimiter: deps.rateLimiter,
    extractDag: (input) =>
      input.billingNodes && input.billingEdges
        ? { nodes: input.billingNodes, edges: input.billingEdges }
        : null,
    prepareCreate: async (input, actor, payload) => {
      if (input.source !== "ledger") return { ...payload, source: "preview" };
      const usage = await measureLedger(deps.transaction, actor, input.billingWindow, input.meterName);
      const entitlement = evaluateUsageEntitlement(usage);
      const stripeEventIdempotencyKey = createHash("sha256")
        .update(JSON.stringify([actor.tenantId, input.billingWindow, input.meterName, usage.consumedUnits]))
        .digest("hex");
      return { ...usage, ...entitlement, source: "ledger", stripeEventIdempotencyKey };
    },
    computeDomainPayload: (input, actor, degraded) => {
      if (input.source === "ledger")
        return { source: input.source, billingWindow: input.billingWindow, meterName: input.meterName };
      const usage = evaluateUsageEntitlement(input);
      const stripeEventIdempotencyKey = createHash("sha256")
        .update(`${actor.tenantId}:${input.billingWindow}:${input.meterName}:${input.consumedUnits}`)
        .digest("hex");
      return {
        contractVersion: "contracts.telemetry.otel.v1",
        planTier: input.planTier,
        billingWindow: input.billingWindow,
        meterName: input.meterName,
        includedUnits: input.includedUnits,
        consumedUnits: input.consumedUnits,
        overageUnits: usage.overageUnits,
        overageCents: usage.overageCents,
        entitlementState: usage.entitlementState,
        stripeEventIdempotencyKey,
        slaTargetCachedCheckMs: 10,
        degradedFallback: degraded,
      };
    },
  });
}

export {
  billingMeteringCreateSchema,
  billingMeteringUpdateSchema,
  createBillingMeteringPrismaRouteHandlers,
  evaluateUsageEntitlement,
};
export type { BillingMeteringCreateInput, BillingMeteringPrismaDeps, BillingMeteringUpdateInput };
