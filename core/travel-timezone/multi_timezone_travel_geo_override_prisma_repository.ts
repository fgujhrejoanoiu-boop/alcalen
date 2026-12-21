import { createHash, createHmac } from "node:crypto";
import { z } from "zod";
import type { AlcalenRole, GuardDecision } from "../../apps/api/v2/src/modules/alcalen/alcalen-auth";
import type { AlcalenBatch13PrismaClient } from "../../apps/api/v2/src/modules/alcalen/alcalen-prisma-types";
import type {
  TenantCircuitBreaker,
  TenantTokenBucketLimiter,
} from "../../apps/api/v2/src/modules/alcalen/alcalen-resilience";
import {
  createAlcalenFeatureRouteHandlers,
  PrismaAlcalenStateRepository,
} from "../../apps/api/v2/src/modules/alcalen/alcalen-route-handler";

const travelTimezoneOverrideCreateSchema = z
  .object({
    hostUserId: z.string().min(2).max(128),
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

  const canonical = `${tenantId}|${input.hostUserId}|${input.homeTimezone}|${input.travelTimezone}|${input.tripStartIso}|${input.tripEndIso}|${input.geoCountryCode.toUpperCase()}`;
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

function createTravelTimezoneOverridePrismaRouteHandlers(deps: TravelTimezoneOverridePrismaDeps) {
  const repository = new PrismaAlcalenStateRepository(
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
