import { createHash, createHmac } from "node:crypto";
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

const invoiceLineItemSchema = z.object({
  description: z.string().trim().min(1).max(256),
  unitPriceCents: z.number().int().min(0).max(100_000_000),
  quantity: z.number().int().min(1).max(10_000),
});

const invoiceNinjaHandoffCreateSchema = z
  .object({
    bookingId: z.string().min(1).max(128),
    r20AccountId: z.string().min(1).max(128),
    r26CrmContactId: z.string().min(1).max(128),
    taxVatId: z
      .string()
      .trim()
      .regex(/^[A-Z]{2}[A-Z0-9]{4,15}$/, "Invalid tax/VAT ID format"),
    lineItems: z.array(invoiceLineItemSchema).min(1).max(200),
    currency: z
      .string()
      .trim()
      .regex(/^[A-Z]{3}$/, "Currency must be a 3-letter ISO-4217 code")
      .default("USD"),
    r20Reachable: z.boolean().default(true),
    syncedReceiptsCount: z.number().int().min(0).optional(),
    totalReceiptsCount: z.number().int().min(0).optional(),
    idempotencyKey: z.string().min(4).optional(),
    handoffNodes: z.array(z.string()).optional(),
    handoffEdges: z.array(z.object({ from: z.string(), to: z.string() })).optional(),
  })
  .refine((v) => {
    if (v.totalReceiptsCount === undefined) return v.syncedReceiptsCount === undefined;
    return (
      Number.isSafeInteger(v.totalReceiptsCount) &&
      v.syncedReceiptsCount !== undefined &&
      v.syncedReceiptsCount <= v.totalReceiptsCount
    );
  }, "Invalid receipt reconciliation totals");
const invoiceNinjaHandoffUpdateSchema = z.object({
  id: z.string().min(1),
  expectedVersion: z.number().int().min(1),
  status: z.enum(["ACTIVE", "CANCELLED", "DEGRADED_FALLBACK"]).optional(),
  r20Reachable: z.never().optional(),
});

type InvoiceLineItemInput = z.infer<typeof invoiceLineItemSchema>;
type InvoiceNinjaHandoffCreateInput = z.infer<typeof invoiceNinjaHandoffCreateSchema>;
type InvoiceNinjaHandoffUpdateInput = z.infer<typeof invoiceNinjaHandoffUpdateSchema>;

interface InvoiceNinjaHandoffPrismaDeps {
  prisma: Pick<AlcalenBatch10PrismaClient, "alcalenInvoiceNinjaHandoffF49" | "alcalenUsageLedger">;
  resolveAuth: (req: {
    headers: Record<string, string | string[] | undefined>;
    requestedTenantId?: string;
    requiredRoles?: readonly AlcalenRole[];
  }) => Promise<GuardDecision>;
  signingSecret: string;
  circuitBreaker?: TenantCircuitBreaker;
  rateLimiter?: TenantTokenBucketLimiter;
}

function buildInvoiceNinjaHandoffPlan(
  input: InvoiceNinjaHandoffCreateInput,
  tenantId: string,
  signingSecret: string,
  degraded: boolean
): {
  contractVersion: string;
  bookingId: string;
  r20AccountId: string;
  r26CrmContactId: string;
  taxVatId: string;
  currency: string;
  lineItemCount: number;
  subtotalCents: number;
  r20Reachable: boolean;
  deliveryState: "AWAITING_R20" | "RETRY_REQUIRED";
  outboxRetryTtlHours: number;
  zeroBillingOverlapVerified: boolean;
  syncedReceiptsRatePct: number;
  kpiCompliant: boolean;
  invoicePayloadDigest: string;
  webhookHandoffSignature: string;
  degradedFallback: boolean;
} {
  const subtotalCents = input.lineItems.reduce((sum, item) => sum + item.unitPriceCents * item.quantity, 0);
  const outboxQueued = !input.r20Reachable || degraded;
  const deliveryState = outboxQueued ? "RETRY_REQUIRED" : "AWAITING_R20";
  const outboxRetryTtlHours = 72;
  // A submitted plan has no delivery receipt. Only an R20 acknowledgement can confirm delivery.
  const zeroBillingOverlapVerified = false;
  const syncedReceiptsRatePct = 0;
  const canonicalPayload = JSON.stringify({
    tenantId,
    bookingId: input.bookingId,
    r20AccountId: input.r20AccountId,
    r26CrmContactId: input.r26CrmContactId,
    taxVatId: input.taxVatId,
    currency: input.currency,
    subtotalCents,
    lineItems: input.lineItems,
    deliveryState,
    outboxRetryTtlHours,
  });

  const invoicePayloadDigest = createHash("sha256").update(canonicalPayload).digest("hex");
  const webhookHandoffSignature = createHmac("sha256", signingSecret).update(canonicalPayload).digest("hex");

  return {
    contractVersion: "internal.billing.v1",
    bookingId: input.bookingId,
    r20AccountId: input.r20AccountId,
    r26CrmContactId: input.r26CrmContactId,
    taxVatId: input.taxVatId,
    currency: input.currency,
    lineItemCount: input.lineItems.length,
    subtotalCents,
    r20Reachable: input.r20Reachable,
    deliveryState,
    outboxRetryTtlHours,
    zeroBillingOverlapVerified,
    syncedReceiptsRatePct,
    kpiCompliant: false,
    invoicePayloadDigest,
    webhookHandoffSignature,
    degradedFallback: degraded,
  };
}

function createInvoiceNinjaHandoffPrismaRouteHandlers(deps: InvoiceNinjaHandoffPrismaDeps) {
  class DecisionRepository extends PrismaAlcalenStateRepository {
    override async updateWithOptimisticLock(
      params: Parameters<PrismaAlcalenStateRepository["updateWithOptimisticLock"]>[0]
    ) {
      const row = await this.findActiveById(params.tenantId, params.id);
      if (!row) return { updated: false, reason: "NOT_FOUND" } as const;
      if (row.version !== params.expectedVersion || row.status === "CANCELLED")
        return { updated: false, reason: "VERSION_CONFLICT" } as const;
      if (params.status === "CANCELLED")
        return super.updateWithOptimisticLock({
          ...params,
          payload: {
            deliveryState: "CANCELLED",
            webhookHandoffSignature: null,
            kpiCompliant: false,
            outboxRetryTtlHours: 0,
          },
        });
      return super.updateWithOptimisticLock(params);
    }
  }
  const repository = new DecisionRepository(
    "R18-F49",
    deps.prisma.alcalenInvoiceNinjaHandoffF49,
    deps.prisma.alcalenUsageLedger
  );

  return createAlcalenFeatureRouteHandlers<InvoiceNinjaHandoffCreateInput, InvoiceNinjaHandoffUpdateInput>({
    featureId: "R18-F49",
    eventType: "com.meridian.r18.r20_invoice_ninja_handoff_bridge.v1",
    routePath: "/api/v2/alcalen/r20-invoice-ninja-handoff-bridge",
    repository,
    resolveAuth: deps.resolveAuth,
    signingSecret: deps.signingSecret,
    createSchema: invoiceNinjaHandoffCreateSchema,
    updateSchema: invoiceNinjaHandoffUpdateSchema,
    circuitBreaker: deps.circuitBreaker,
    rateLimiter: deps.rateLimiter,
    extractDag: (input) =>
      input.handoffNodes && input.handoffEdges
        ? { nodes: input.handoffNodes, edges: input.handoffEdges }
        : null,
    computeDomainPayload: (input, actor, degraded) =>
      buildInvoiceNinjaHandoffPlan(input, actor.tenantId, deps.signingSecret, degraded),
  });
}

export {
  buildInvoiceNinjaHandoffPlan,
  createInvoiceNinjaHandoffPrismaRouteHandlers,
  invoiceLineItemSchema,
  invoiceNinjaHandoffCreateSchema,
  invoiceNinjaHandoffUpdateSchema,
};
export type {
  InvoiceLineItemInput,
  InvoiceNinjaHandoffCreateInput,
  InvoiceNinjaHandoffPrismaDeps,
  InvoiceNinjaHandoffUpdateInput,
};
