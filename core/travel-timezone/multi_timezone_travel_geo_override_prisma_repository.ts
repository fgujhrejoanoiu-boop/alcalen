import { createHash, createHmac } from "node:crypto";
import { DateTime } from "luxon";
import { z } from "zod";
import type { AlcalenRole, GuardDecision } from "../../apps/api/v2/src/modules/alcalen/alcalen-auth";
import type { AlcalenBatch13PrismaClient } from "../../apps/api/v2/src/modules/alcalen/alcalen-prisma-types";
import type {
  TenantCircuitBreaker,
  TenantTokenBucketLimiter,
} from "../../apps/api/v2/src/modules/alcalen/alcalen-resilience";
import {
  AlcalenDomainInvariantError,
  createAlcalenFeatureRouteHandlers,
  PrismaAlcalenStateRepository,
} from "../../apps/api/v2/src/modules/alcalen/alcalen-route-handler";

const travelTimezoneOverrideCreateSchema = z
  .object({
    hostUserId: z.string().trim().min(2).max(128),
    homeTimezone: z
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
      }, "Unknown time zone"),
    travelTimezone: z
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
      }, "Unknown time zone"),
    availabilityInstants: z.array(z.string().datetime()).max(100).optional(),
    tripStartIso: z.string().datetime(),
    tripEndIso: z.string().datetime(),
    geoCountryCode: z
      .string()
      .toUpperCase()
      .regex(/^[A-Z]{2}$/),
    workingHoursStart: z
      .string()
      .regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/)
      .default("09:00"),
    workingHoursEnd: z
      .string()
      .regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/)
      .default("17:00"),
    autoRevertEnabled: z.boolean().default(true),
    dstTransitionSafe: z.boolean().default(true),
    idempotencyKey: z.string().min(4).optional(),
    itineraryNodes: z.array(z.string()).optional(),
    itineraryEdges: z.array(z.object({ from: z.string(), to: z.string() })).optional(),
  })
  .refine(
    (v) => Date.parse(v.tripStartIso) < Date.parse(v.tripEndIso) && v.workingHoursStart !== v.workingHoursEnd,
    "Invalid trip or working interval"
  );
const travelTimezoneOverrideUpdateSchema = z.object({
  id: z.string().min(1),
  expectedVersion: z.number().int().min(1),
  status: z.enum(["ACTIVE", "IN_TRANSIT", "REVERTED", "DEGRADED_FALLBACK"]).optional(),
  travelTimezone: z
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
    .optional(),
});

type TravelTimezoneOverrideCreateInput = z.infer<typeof travelTimezoneOverrideCreateSchema>;
type TravelTimezoneOverrideUpdateInput = z.infer<typeof travelTimezoneOverrideUpdateSchema>;

interface TravelTimezoneOverridePrismaDeps {
  reserveWindow: (tenantId: string, receipt: string, window: Record<string, unknown>) => Promise<boolean>;
  prisma: Pick<AlcalenBatch13PrismaClient, "alcalenTravelTimezoneOverrideF61" | "alcalenUsageLedger">;
  resolveAuth: (req: {
    headers: Record<string, string | string[] | undefined>;
    requestedTenantId?: string;
    requiredRoles?: readonly AlcalenRole[];
  }) => Promise<GuardDecision>;
  signingSecret: string;
  circuitBreaker?: TenantCircuitBreaker;
  rateLimiter?: TenantTokenBucketLimiter;
}

interface TravelTimezoneScheduleEvaluation {
  validWindow: boolean;
  tripDurationHours: number;
  timezoneChanged: boolean;
  overrideDigest: string;
  scheduleSignature: string;
}

function evaluateTravelTimezoneOverride(
  tenantId: string,
  input: TravelTimezoneOverrideCreateInput,
  signingSecret: string
): TravelTimezoneScheduleEvaluation {
  const startMs = Date.parse(input.tripStartIso);
  const endMs = Date.parse(input.tripEndIso);
  const tripDurationHours = Number(Math.max(0, (endMs - startMs) / 3_600_000).toFixed(2));
  const validWindow = endMs > startMs;
  const timezoneChanged = input.homeTimezone !== input.travelTimezone;

  const canonical = JSON.stringify([
    tenantId,
    input.hostUserId,
    input.homeTimezone,
    input.travelTimezone,
    input.tripStartIso,
    input.tripEndIso,
    input.geoCountryCode.toUpperCase(),
    input.workingHoursStart,
    input.workingHoursEnd,
    input.autoRevertEnabled,
    input.dstTransitionSafe,
    input.availabilityInstants ?? [],
  ]);
  const overrideDigest = createHash("sha256").update(canonical).digest("hex");
  const scheduleSignature = createHmac("sha256", signingSecret).update(overrideDigest).digest("hex");

  return {
    validWindow,
    tripDurationHours,
    timezoneChanged,
    overrideDigest,
    scheduleSignature,
  };
}

function projectAvailability(input: TravelTimezoneOverrideCreateInput) {
  const from = Date.parse(input.tripStartIso),
    to = Date.parse(input.tripEndIso);
  const start = input.workingHoursStart,
    end = input.workingHoursEnd;
  return (input.availabilityInstants ?? []).map((instant) => {
    const ms = Date.parse(instant);
    const traveling = from <= ms && ms < to;
    const zone = traveling ? input.travelTimezone : input.homeTimezone;
    const local = DateTime.fromMillis(ms, { zone });
    const time = local.toFormat("HH:mm", { locale: "en-US" });
    const inWorkingHours = start < end ? time >= start && time < end : time >= start || time < end;
    return { instant, zone, traveling, localTime: time, offsetMinutes: local.offset, inWorkingHours };
  });
}
function buildTravelTimezonePayload(
  input: TravelTimezoneOverrideCreateInput,
  tenantId: string,
  signingSecret: string,
  degraded: boolean
): Record<string, unknown> {
  const evaluation = evaluateTravelTimezoneOverride(tenantId, input, signingSecret);
  return {
    contractVersion: "internal.core.v1",
    featureId: "R18-F61",
    availabilityInstants: input.availabilityInstants,
    workingTimeProjection: projectAvailability(input),
    hostUserId: input.hostUserId,
    homeTimezone: input.homeTimezone,
    travelTimezone: input.travelTimezone,
    tripStartIso: input.tripStartIso,
    tripEndIso: input.tripEndIso,
    geoCountryCode: input.geoCountryCode.toUpperCase(),
    workingHoursStart: input.workingHoursStart,
    workingHoursEnd: input.workingHoursEnd,
    autoRevertEnabled: input.autoRevertEnabled,
    dstTransitionSafe: input.dstTransitionSafe,
    validWindow: evaluation.validWindow,
    tripDurationHours: evaluation.tripDurationHours,
    timezoneChanged: evaluation.timezoneChanged,
    overrideDigest: evaluation.overrideDigest,
    scheduleSignature: evaluation.scheduleSignature,
    degradedFallback: degraded,
  };
}

// Use a per-host transaction lock and half-open intervals so adjacent trips are valid.
async function reserveTravelWindow(
  tx: import("@calcom/prisma").PrismaTransaction,
  tenantId: string,
  receipt: string,
  window: Record<string, unknown>
) {
  const host = String(window.hostUserId);
  const key = JSON.stringify(["travel-v1", tenantId, host]);
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${key},0))`;
  const rows = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM "alcalen_travel_timezone_overrides_f61"
 WHERE "tenantId"=${tenantId} AND "deletedAt" IS NULL AND status<>'REVERTED' AND "idempotencyKey"<>${receipt}
 AND "payloadJson"::jsonb->>'hostUserId'=${host}
 AND ("payloadJson"::jsonb->>'tripStartIso')::timestamptz<${new Date(String(window.tripEndIso))}
 AND ("payloadJson"::jsonb->>'tripEndIso')::timestamptz>${new Date(String(window.tripStartIso))} LIMIT 1`;
  return !rows.length;
}
function createTravelTimezoneOverridePrismaRouteHandlers(deps: TravelTimezoneOverridePrismaDeps) {
  class LifecycleRepository extends PrismaAlcalenStateRepository {
    override async createOrDeduplicate(
      params: Parameters<PrismaAlcalenStateRepository["createOrDeduplicate"]>[0]
    ) {
      const { tenantId, idempotencyKey, payload } = params;
      const existing = await deps.prisma.alcalenTravelTimezoneOverrideF61.findUnique({
        where: { tenantId_idempotencyKey: { tenantId, idempotencyKey } },
      });
      if (!existing && !(await deps.reserveWindow(tenantId, idempotencyKey, payload)))
        throw new AlcalenDomainInvariantError(
          409,
          "OVERLAPPING_TRIP",
          "Travel window conflicts with an existing trip"
        );
      return super.createOrDeduplicate(params);
    }
    override async updateWithOptimisticLock(
      params: Parameters<PrismaAlcalenStateRepository["updateWithOptimisticLock"]>[0]
    ) {
      const row = await this.findActiveById(params.tenantId, params.id);
      if (!row) return { updated: false, reason: "NOT_FOUND" } as const;
      const conflict = { updated: false, reason: "VERSION_CONFLICT" } as const;
      if (row.version !== params.expectedVersion) return conflict;
      if (row.status === "REVERTED") return conflict;
      if (params.status === "REVERTED")
        return super.updateWithOptimisticLock({
          ...params,
          payload: {
            scheduleSignature: null,
            overrideDigest: null,
            timezoneChanged: false,
            workingTimeProjection: [],
            availabilityInstants: [],
          },
        });
      const prior = JSON.parse(row.payloadJson);
      const parsed = travelTimezoneOverrideCreateSchema.safeParse({ ...prior, ...params.payload });
      if (!parsed.success) return conflict;
      const payload = buildTravelTimezonePayload(
        parsed.data,
        params.tenantId,
        deps.signingSecret,
        prior.degradedFallback === true
      );
      return super.updateWithOptimisticLock({ ...params, payload });
    }
  }
  const repository = new LifecycleRepository(
    "R18-F61",
    deps.prisma.alcalenTravelTimezoneOverrideF61,
    deps.prisma.alcalenUsageLedger
  );

  return createAlcalenFeatureRouteHandlers({
    featureId: "R18-F61",
    eventType: "com.meridian.r18.multi_timezone_travel_geo_override.v1",
    routePath: "/api/v2/alcalen/multi-timezone-travel-geo-override",
    repository,
    resolveAuth: deps.resolveAuth,
    signingSecret: deps.signingSecret,
    createSchema: travelTimezoneOverrideCreateSchema,
    updateSchema: travelTimezoneOverrideUpdateSchema,
    circuitBreaker: deps.circuitBreaker,
    rateLimiter: deps.rateLimiter,
    extractDag: (input) =>
      input.itineraryNodes && input.itineraryEdges
        ? { nodes: input.itineraryNodes, edges: input.itineraryEdges }
        : null,
    computeDomainPayload: (input, actor, degraded) =>
      buildTravelTimezonePayload(input, actor.tenantId, deps.signingSecret, degraded),
  });
}

export {
  projectAvailability,
  reserveTravelWindow,
  createTravelTimezoneOverridePrismaRouteHandlers,
  evaluateTravelTimezoneOverride,
  travelTimezoneOverrideCreateSchema,
  travelTimezoneOverrideUpdateSchema,
};
export type {
  TravelTimezoneOverrideCreateInput,
  TravelTimezoneOverridePrismaDeps,
  TravelTimezoneOverrideUpdateInput,
  TravelTimezoneScheduleEvaluation,
};
