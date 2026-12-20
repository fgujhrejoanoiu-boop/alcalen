import { z } from "zod";

const ISO_DATETIME_REGEX = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:\d{2})$/;

const IsoDateTimeSchema = z
  .string()
  .regex(ISO_DATETIME_REGEX, "Must be a valid ISO-8601 UTC/offset timestamp")
  .refine((value) => !Number.isNaN(Date.parse(value)), "Timestamp must be parseable");

const TimeSlotWindowSchema = z
  .object({
    startIso: IsoDateTimeSchema,
    endIso: IsoDateTimeSchema,
  })
  .strict()
  .refine((slot) => Date.parse(slot.endIso) > Date.parse(slot.startIso), {
    message: "Slot endIso must be strictly after startIso",
    path: ["endIso"],
  });

const PanelHostRoleSchema = z.enum(["LEAD", "INTERVIEWER", "OBSERVER", "SPECIALIST"]);

const PanelHostInputSchema = z
  .object({
    hostId: z.string().trim().min(1).max(128),
    displayName: z.string().trim().min(1).max(160),
    role: PanelHostRoleSchema.default("INTERVIEWER"),
    required: z.boolean().default(true),
    timezone: z.string().trim().min(1).max(64).default("UTC"),
    availableSlots: z.array(TimeSlotWindowSchema).max(200).optional(),
  })
  .strict();

const VectorClockSchema = z.record(z.string().trim().min(1).max(128), z.number().int().min(0));

const CollectiveSlotSchema = z
  .object({
    startIso: IsoDateTimeSchema,
    endIso: IsoDateTimeSchema,
    requiredHostIds: z.array(z.string().trim().min(1)).min(1),
    optionalHostIds: z.array(z.string().trim().min(1)).default([]),
    source: z.enum(["LIVE_POOL", "SES2_DETERMINISTIC_FALLBACK"]),
  })
  .strict();

const PanelStatusSchema = z.enum(["PENDING", "SYNCHRONIZED", "DEGRADED_FALLBACK", "CONFLICT", "ARCHIVED"]);

const MultiHostPanelRequestSchema = z
  .object({
    schemaVersion: z.literal("internal.core.v1").default("internal.core.v1"),
    tenantId: z.string().trim().min(1).max(128).optional(),
    idempotencyKey: z.string().trim().min(8).max(128).optional(),
    panelName: z.string().trim().min(1).max(160),
    eventTypeSlug: z.string().trim().min(1).max(128),
    windowStartIso: IsoDateTimeSchema,
    windowEndIso: IsoDateTimeSchema,
    slotDurationMinutes: z.number().int().min(15).max(480),
    bufferBeforeMinutes: z.number().int().min(0).max(120).default(0),
    bufferAfterMinutes: z.number().int().min(0).max(120).default(0),
    hosts: z.array(PanelHostInputSchema).min(2).max(25),
    lamportClock: z.number().int().min(0).default(0),
    vectorClock: VectorClockSchema.default({}),
    expectedVersion: z.number().int().min(1).optional(),
  })
  .strict()
  .refine((data) => Date.parse(data.windowEndIso) > Date.parse(data.windowStartIso), {
    message: "windowEndIso must be strictly after windowStartIso",
    path: ["windowEndIso"],
  })
  .refine((data) => data.hosts.some((host) => host.required), {
    message: "At least one required panel host must be specified",
    path: ["hosts"],
  })
  .refine(
    (data) => {
      const seen = new Set<string>();
      for (const host of data.hosts) {
        if (seen.has(host.hostId)) {
          return false;
        }
        seen.add(host.hostId);
      }
      return true;
    },
    {
      message: "Panel hosts must have unique hostId values",
      path: ["hosts"],
    }
  );

const MultiHostDeltaOperationSchema = z.enum([
  "UPSERT_HOST_AVAILABILITY",
  "ADD_HOST",
  "REMOVE_HOST",
  "UPDATE_WINDOW",
  "COMPACT_SNAPSHOT",
]);

const MultiHostDeltaSchema = z
  .object({
    schemaVersion: z.literal("internal.core.v1").default("internal.core.v1"),
    id: z.string().uuid(),
    tenantId: z.string().trim().min(1).max(128).optional(),
    expectedVersion: z.number().int().min(1),
    deltaId: z.string().trim().min(4).max(128),
    originNodeId: z.string().trim().min(1).max(128),
    lamportClock: z.number().int().min(0),
    vectorClock: VectorClockSchema,
    operation: MultiHostDeltaOperationSchema,
    host: PanelHostInputSchema.optional(),
    removeHostId: z.string().trim().min(1).max(128).optional(),
    windowStartIso: IsoDateTimeSchema.optional(),
    windowEndIso: IsoDateTimeSchema.optional(),
    slotDurationMinutes: z.number().int().min(15).max(480).optional(),
  })
  .strict()
  .refine(
    (data) => {
      if (data.operation === "UPSERT_HOST_AVAILABILITY" || data.operation === "ADD_HOST") {
        return data.host !== undefined;
      }
      if (data.operation === "REMOVE_HOST") {
        return data.removeHostId !== undefined;
      }
      if (data.operation === "UPDATE_WINDOW") {
        return data.windowStartIso !== undefined && data.windowEndIso !== undefined;
      }
      return true;
    },
    {
      message: "Delta payload is missing fields required for the specified operation",
      path: ["operation"],
    }
  )
  .refine(
    (data) => {
      if (data.windowStartIso && data.windowEndIso) {
        return Date.parse(data.windowEndIso) > Date.parse(data.windowStartIso);
      }
      return true;
    },
    {
      message: "windowEndIso must be strictly after windowStartIso",
      path: ["windowEndIso"],
    }
  );

const AppliedDeltaRecordSchema = z
  .object({
    deltaId: z.string().trim().min(1),
    originNodeId: z.string().trim().min(1),
    lamportClock: z.number().int().min(0),
    operation: MultiHostDeltaOperationSchema,
    appliedAtIso: IsoDateTimeSchema,
  })
  .strict();

const MultiHostPanelPayloadSchema = z
  .object({
    schemaVersion: z.literal("internal.core.v1"),
    panelName: z.string().trim().min(1),
    eventTypeSlug: z.string().trim().min(1),
    windowStartIso: IsoDateTimeSchema,
    windowEndIso: IsoDateTimeSchema,
    slotDurationMinutes: z.number().int().min(15).max(480),
    bufferBeforeMinutes: z.number().int().min(0).max(120),
    bufferAfterMinutes: z.number().int().min(0).max(120),
    hosts: z.array(PanelHostInputSchema).min(1),
    collectiveSlots: z.array(CollectiveSlotSchema),
    vectorClock: VectorClockSchema,
    degradedMode: z.boolean(),
    fallbackReason: z.string().nullable(),
    adapterLatencyMs: z.number().min(0),
    compactedDeltaCount: z.number().int().min(0),
    lastSnapshotCompactedAtIso: IsoDateTimeSchema.nullable(),
    recentDeltas: z.array(AppliedDeltaRecordSchema),
  })
  .strict();

const MultiHostPanelStateSchema = z
  .object({
    id: z.string().uuid(),
    tenantId: z.string().trim().min(1).max(128),
    idempotencyKey: z.string().trim().min(1).max(128),
    version: z.number().int().min(1),
    lamportClock: z.number().int().min(0),
    status: PanelStatusSchema,
    payload: MultiHostPanelPayloadSchema,
    auditChecksum: z.string().regex(/^[a-f0-9]{64}$/, "Must be a 64-char hex SHA-256 checksum"),
    createdAt: IsoDateTimeSchema,
    updatedAt: IsoDateTimeSchema,
  })
  .strict();

const MultiHostStreamEventSchema = z
  .object({
    eventType: z.literal("com.meridian.r18.multi_host_collective_panel_booking.v1"),
    stage: z.enum([
      "VALIDATED",
      "POOL_FETCHED",
      "INTERSECTION_COMPUTED",
      "DELTA_RECONCILED",
      "SNAPSHOT_COMPACTED",
      "COMMITTED",
    ]),
    stateId: z.string().uuid(),
    tenantId: z.string().trim().min(1),
    version: z.number().int().min(1),
    lamportClock: z.number().int().min(0),
    progressPercent: z.number().int().min(0).max(100),
    degradedMode: z.boolean(),
    slotCount: z.number().int().min(0),
    auditChecksum: z
      .string()
      .regex(/^[a-f0-9]{64}$/)
      .optional(),
    emittedAtIso: IsoDateTimeSchema,
  })
  .strict();

type TimeSlotWindow = z.infer<typeof TimeSlotWindowSchema>;
type PanelHostRole = z.infer<typeof PanelHostRoleSchema>;
type PanelHostInput = z.infer<typeof PanelHostInputSchema>;
type VectorClock = z.infer<typeof VectorClockSchema>;
type CollectiveSlot = z.infer<typeof CollectiveSlotSchema>;
type PanelStatus = z.infer<typeof PanelStatusSchema>;
type MultiHostPanelRequest = z.infer<typeof MultiHostPanelRequestSchema>;
type MultiHostDeltaOperation = z.infer<typeof MultiHostDeltaOperationSchema>;
type MultiHostDelta = z.infer<typeof MultiHostDeltaSchema>;
type AppliedDeltaRecord = z.infer<typeof AppliedDeltaRecordSchema>;
type MultiHostPanelPayload = z.infer<typeof MultiHostPanelPayloadSchema>;
type MultiHostPanelState = z.infer<typeof MultiHostPanelStateSchema>;
type MultiHostStreamEvent = z.infer<typeof MultiHostStreamEventSchema>;

export {
  AppliedDeltaRecordSchema,
  CollectiveSlotSchema,
  IsoDateTimeSchema,
  MultiHostDeltaOperationSchema,
  MultiHostDeltaSchema,
  MultiHostPanelPayloadSchema,
  MultiHostPanelRequestSchema,
  MultiHostPanelStateSchema,
  MultiHostStreamEventSchema,
  PanelHostInputSchema,
  PanelHostRoleSchema,
  PanelStatusSchema,
  TimeSlotWindowSchema,
  VectorClockSchema,
};

export type {
  AppliedDeltaRecord,
  CollectiveSlot,
  MultiHostDelta,
  MultiHostDeltaOperation,
  MultiHostPanelPayload,
  MultiHostPanelRequest,
  MultiHostPanelState,
  MultiHostStreamEvent,
  PanelHostInput,
  PanelHostRole,
  PanelStatus,
  TimeSlotWindow,
  VectorClock,
};
