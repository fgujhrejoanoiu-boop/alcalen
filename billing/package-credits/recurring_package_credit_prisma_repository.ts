import { createHash, createHmac } from "node:crypto";
import { DateTime } from "luxon";
import { RRule } from "rrule";
import { z } from "zod";
import type { AlcalenRole, GuardDecision } from "../../apps/api/v2/src/modules/alcalen/alcalen-auth";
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

const recurringPackageCreditCreateSchema = z
  .object({
    packageId: z.string().trim().min(1).max(128),
    clientId: z.string().min(1).max(128),
    totalCredits: z.number().int().min(1).max(10_000),
    redeemedCredits: z.number().int().min(0).max(10_000).default(0),
    requestedSessions: z.number().int().min(1).max(1_000),
    rrule: z.string().min(5).max(256),
    firstSessionIso: z
      .string()
      .datetime({ precision: 0 })
      .optional()
      .or(z.string().datetime({ precision: 3 })),
    ianaTimezone: z
      .string()
      .trim()
      .min(1)
      .max(64)
      .refine((zone) => {
        try {
          new Intl.DateTimeFormat("en", { timeZone: zone });
          return !/^[+-]/.test(zone);
        } catch {
          return false;
        }
      }, "Unknown time zone")
      .default("UTC"),
    expiresAtIso: z.string().datetime().optional(),
    r20InvoiceRef: z.string().min(1).max(128).default("r20_inv_default"),
    r26ContactId: z.string().min(1).max(64).default("r26_contact_default"),
    idempotencyKey: z.string().min(4).optional(),
    seriesNodes: z.array(z.string()).optional(),
    seriesEdges: z.array(z.object({ from: z.string(), to: z.string() })).optional(),
  })
  .refine((v) => {
    if (v.redeemedCredits > v.totalCredits) return false;
    const fields = new Map<string, string>();
    for (const token of v.rrule.split(";")) {
      const [name, value, ...other] = token.split("=");
      if (!name || !value || other.length || fields.has(name)) return false;
      fields.set(name, value);
    }
    if (v.firstSessionIso) {
      if (!fields.has("COUNT")) return false;
      for (const name of Array.from(fields.keys()))
        if (!["COUNT", "FREQ", "BYDAY", "INTERVAL"].includes(name)) return false;
      if (fields.has("INTERVAL") && !/^(?:[1-9]|1[0-2])$/.test(fields.get("INTERVAL") ?? "")) return false;
      if (fields.has("BYDAY")) {
        const days = (fields.get("BYDAY") ?? "").split(",");
        if (
          fields.get("FREQ") !== "WEEKLY" ||
          days.length !== new Set(days).size ||
          days.some((day) => !/^(MO|TU|WE|TH|FR|SA|SU)$/.test(day))
        )
          return false;
      }
    }
    const count = fields.get("COUNT");
    return (
      ["DAILY", "WEEKLY", "MONTHLY", "YEARLY"].includes(fields.get("FREQ") ?? "") &&
      (count === undefined || (!fields.has("UNTIL") && String(v.requestedSessions) === count))
    );
  }, "Invalid recurrence or credit totals");
const recurringPackageCreditUpdateSchema = z.object({
  id: z.string().min(1),
  expectedVersion: z.number().int().min(1),
  status: z.enum(["ACTIVE"]).optional(),
  redeemedCredits: z.never().optional(),
  requestedSessions: z.never().optional(),
  expiresAtIso: z.never().optional(),
});

type RecurringPackageCreditCreateInput = z.infer<typeof recurringPackageCreditCreateSchema>;
type RecurringPackageCreditUpdateInput = z.infer<typeof recurringPackageCreditUpdateSchema>;

interface RecurringPackageCreditPrismaDeps {
  lockCreditHistory: (
    tenantId: string,
    packageId: string
  ) => Promise<Array<{ idempotencyKey: string; payloadJson: string }>>;
  prisma: Pick<AlcalenBatch12PrismaClient, "alcalenRecurringPackageCreditF57" | "alcalenUsageLedger">;
  resolveAuth: (req: {
    headers: Record<string, string | string[] | undefined>;
    requestedTenantId?: string;
    requiredRoles?: readonly AlcalenRole[];
  }) => Promise<GuardDecision>;
  signingSecret: string;
  circuitBreaker?: TenantCircuitBreaker;
  rateLimiter?: TenantTokenBucketLimiter;
}

interface PackageCreditLedgerEvaluation {
  remainingCredits: number;
  projectedRemainingCredits: number;
  overRedemptionBlocked: boolean;
  overRedeemedCount: number;
  packageExpired: boolean;
  ianaAnchorRuleApplied: boolean;
  anchoredTimezone: string;
  ledgerAction: "REDEEM_SERIES_SESSIONS" | "BLOCK_OVER_REDEMPTION" | "BLOCK_EXPIRED_PACKAGE";
}

function isPackageExpired(expiresAtIso: string | undefined, referenceNowMs: number): boolean {
  if (!expiresAtIso) {
    return false;
  }
  const expiresMs = Date.parse(expiresAtIso);
  if (Number.isNaN(expiresMs)) {
    return false;
  }
  return expiresMs <= referenceNowMs;
}

function evaluatePackageCreditLedger(input: {
  totalCredits: number;
  redeemedCredits: number;
  requestedSessions: number;
  rrule: string;
  ianaTimezone: string;
  expiresAtIso?: string;
  nowMs?: number;
}): PackageCreditLedgerEvaluation {
  const referenceNowMs = input.nowMs ?? Date.now();
  const remainingCredits = Math.max(0, input.totalCredits - input.redeemedCredits);
  const overRedemptionBlocked = input.redeemedCredits + input.requestedSessions > input.totalCredits;
  const packageExpired = isPackageExpired(input.expiresAtIso, referenceNowMs);
  const anchoredTimezone = input.ianaTimezone.trim() || "UTC";
  const ianaAnchorRuleApplied = anchoredTimezone.length > 0 && input.rrule.trim().length > 0;

  if (packageExpired) {
    return {
      remainingCredits,
      projectedRemainingCredits: remainingCredits,
      overRedemptionBlocked,
      overRedeemedCount: 0,
      packageExpired: true,
      ianaAnchorRuleApplied,
      anchoredTimezone,
      ledgerAction: "BLOCK_EXPIRED_PACKAGE",
    };
  }

  if (overRedemptionBlocked) {
    return {
      remainingCredits,
      projectedRemainingCredits: remainingCredits,
      overRedemptionBlocked: true,
      overRedeemedCount: 0,
      packageExpired: false,
      ianaAnchorRuleApplied,
      anchoredTimezone,
      ledgerAction: "BLOCK_OVER_REDEMPTION",
    };
  }

  const projectedRemainingCredits = Math.max(
    0,
    input.totalCredits - (input.redeemedCredits + input.requestedSessions)
  );

  return {
    remainingCredits,
    projectedRemainingCredits,
    overRedemptionBlocked: false,
    overRedeemedCount: 0,
    packageExpired: false,
    ianaAnchorRuleApplied,
    anchoredTimezone,
    ledgerAction: "REDEEM_SERIES_SESSIONS",
  };
}

async function lockCreditHistory(
  tx: import("@calcom/prisma").PrismaTransaction,
  tenantId: string,
  packageId: string
) {
  // Keep soft-deleted debits in the balance. Hiding a schedule never issues a refund.
  const key = JSON.stringify(["package-credits-v1", tenantId, packageId]);
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${key},0))`;
  return tx.$queryRaw<
    Array<{ idempotencyKey: string; payloadJson: string }>
  >`SELECT "idempotencyKey","payloadJson" FROM "alcalen_recurring_package_credits_f57" WHERE "tenantId"=${tenantId} AND "payloadJson"::jsonb->>'packageId'=${packageId} AND "payloadJson"::jsonb->>'ledgerAction'='REDEEM_SERIES_SESSIONS'`;
}
function expandSessions(input: RecurringPackageCreditCreateInput) {
  if (!input.firstSessionIso) return [];
  const zone = input.ianaTimezone;
  const first = DateTime.fromISO(input.firstSessionIso, { zone });
  function invalid(): never {
    throw new AlcalenDomainInvariantError(
      422,
      "INVALID_SESSION_WINDOW",
      "Choose an unambiguous local start and a series within the package window"
    );
  }
  if (!first.isValid || first.millisecond !== 0) return invalid();
  // Enumerate wall-clock dates, then resolve each in the host zone. Never add a fixed UTC day across DST.
  const dtstart = first.toUTC(0, { keepLocalTime: true }).toJSDate();
  const rule = new RRule(
    { ...RRule.parseString(input.rrule), dtstart, count: input.requestedSessions },
    true
  );
  const dates = rule.all();
  if (dates.length !== input.requestedSessions || dates[0].getTime() !== dtstart.getTime()) return invalid();
  const expiry = input.expiresAtIso ? Date.parse(input.expiresAtIso) : Infinity;
  return dates.map((date) => {
    const wall = DateTime.fromJSDate(date, { zone: "UTC" });
    const local = wall.setZone(zone, { keepLocalTime: true });
    if (
      !local.isValid ||
      local.toUTC(0, { keepLocalTime: true }).toMillis() !== date.getTime() ||
      local.getPossibleOffsets().length !== 1 ||
      local.toMillis() >= expiry
    )
      return invalid();
    return local.toJSDate().toISOString();
  });
}
function creditRepository(deps: RecurringPackageCreditPrismaDeps) {
  class SeriesRepository extends PrismaAlcalenStateRepository {
    override async createOrDeduplicate(
      params: Parameters<PrismaAlcalenStateRepository["createOrDeduplicate"]>[0]
    ) {
      const value = params.payload;
      if (value.ledgerAction !== "REDEEM_SERIES_SESSIONS") return super.createOrDeduplicate(params);
      const rows = await deps.lockCreditHistory(params.tenantId, String(value.packageId));
      if (rows.some((row) => row.idempotencyKey === params.idempotencyKey))
        return super.createOrDeduplicate(params);
      if (typeof value.expiresAtIso === "string" && Date.parse(value.expiresAtIso) <= Date.now())
        throw new AlcalenDomainInvariantError(409, "PACKAGE_EXPIRED", "The package has expired");
      let spent = 0;
      for (const row of rows) {
        const prior = JSON.parse(row.payloadJson);
        if (
          prior.totalCredits !== value.totalCredits ||
          prior.clientId !== value.clientId ||
          prior.expiresAtIso !== value.expiresAtIso ||
          prior.r20InvoiceRef !== value.r20InvoiceRef ||
          prior.r26ContactId !== value.r26ContactId
        )
          throw new AlcalenDomainInvariantError(409, "PACKAGE_MISMATCH", "The package terms have changed");
        const next = prior.redeemedCredits + prior.requestedSessions;
        if (!Number.isSafeInteger(next))
          throw new AlcalenDomainInvariantError(409, "PACKAGE_INVALID", "Invalid package balance");
        spent = Math.max(spent, next);
      }
      if (rows.length && value.redeemedCredits !== spent)
        throw new AlcalenDomainInvariantError(
          409,
          "STALE_CREDIT_BALANCE",
          "Refresh the package balance before redemption"
        );
      return super.createOrDeduplicate(params);
    }
  }
  return new SeriesRepository(
    "R18-F57",
    deps.prisma.alcalenRecurringPackageCreditF57,
    deps.prisma.alcalenUsageLedger
  );
}
function createRecurringPackageCreditPrismaRouteHandlers(deps: RecurringPackageCreditPrismaDeps) {
  const repository = creditRepository(deps);

  return createAlcalenFeatureRouteHandlers<
    RecurringPackageCreditCreateInput,
    RecurringPackageCreditUpdateInput
  >({
    featureId: "R18-F57",
    eventType: "com.meridian.r18.recurring_series_package_credits.v1",
    routePath: "/api/v2/alcalen/recurring-series-package-credits",
    repository,
    resolveAuth: deps.resolveAuth,
    signingSecret: deps.signingSecret,
    createSchema: recurringPackageCreditCreateSchema,
    updateSchema: recurringPackageCreditUpdateSchema,
    circuitBreaker: deps.circuitBreaker,
    rateLimiter: deps.rateLimiter,
    extractDag: (input) =>
      input.seriesNodes && input.seriesEdges ? { nodes: input.seriesNodes, edges: input.seriesEdges } : null,
    computeDomainPayload: (input, actor) => {
      const evaluation = evaluatePackageCreditLedger({
        totalCredits: input.totalCredits,
        redeemedCredits: input.redeemedCredits,
        requestedSessions: input.requestedSessions,
        rrule: input.rrule,
        ianaTimezone: input.ianaTimezone,
        expiresAtIso: input.expiresAtIso,
      });
      const expiresMarker = input.expiresAtIso ?? "NO_EXPIRY";
      const sessions = expandSessions(input);
      const canonical = JSON.stringify([
        "alcalen.package.v2",
        input.r20InvoiceRef,
        input.r26ContactId,
        sessions,
        actor.tenantId,
        input.packageId,
        input.clientId,
        String(input.totalCredits),
        String(input.redeemedCredits),
        String(input.requestedSessions),
        input.rrule,
        evaluation.anchoredTimezone,
        expiresMarker,
        evaluation.ledgerAction,
      ]);
      const auditDigest = createHash("sha256").update(canonical).digest("hex");
      const ledgerAttestation = createHmac("sha256", deps.signingSecret).update(canonical).digest("hex");

      return {
        packageId: input.packageId,
        clientId: input.clientId,
        totalCredits: input.totalCredits,
        redeemedCredits: input.redeemedCredits,
        requestedSessions: input.requestedSessions,
        rrule: input.rrule,
        ianaTimezone: evaluation.anchoredTimezone,
        expiresAtIso: input.expiresAtIso ?? null,
        r20InvoiceRef: input.r20InvoiceRef,
        r26ContactId: input.r26ContactId,
        remainingCredits: evaluation.remainingCredits,
        projectedRemainingCredits: evaluation.projectedRemainingCredits,
        overRedemptionBlocked: evaluation.overRedemptionBlocked,
        overRedeemedCount: evaluation.overRedeemedCount,
        packageExpired: evaluation.packageExpired,
        ianaAnchorRuleApplied: evaluation.ianaAnchorRuleApplied,
        ledgerAction: evaluation.ledgerAction,
        auditDigest,
        sessionStartTimes: sessions,
        scheduleState: sessions.length ? "EXPANDED" : "UNSCHEDULED",
        ledgerAttestation,
      };
    },
  });
}

export {
  expandSessions,
  lockCreditHistory,
  createRecurringPackageCreditPrismaRouteHandlers,
  evaluatePackageCreditLedger,
  recurringPackageCreditCreateSchema,
  recurringPackageCreditUpdateSchema,
};
export type {
  PackageCreditLedgerEvaluation,
  RecurringPackageCreditCreateInput,
  RecurringPackageCreditPrismaDeps,
  RecurringPackageCreditUpdateInput,
};
