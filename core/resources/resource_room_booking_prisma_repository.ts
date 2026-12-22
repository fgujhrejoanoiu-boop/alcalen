import { createHash } from "node:crypto";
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

const roomCandidateSchema = z.object({
  roomId: z.string().trim().min(1).max(64),
  capacity: z.number().int().min(1).max(500),
  equipmentTags: z.array(z.string().min(1).max(64)).max(30),
  availableSlotIds: z
    .array(z.string().trim().min(1).max(64))
    .max(100)
    .refine((v) => new Set(v).size === v.length, "Duplicate slot"),
});

const resourceBookingCreateSchema = z.object({
  locationId: z.string().min(1).max(64),
  rebacLocationPolicyId: z.string().min(1).max(128),
  attendeeCount: z.number().int().min(1).max(500),
  requiredEquipment: z.array(z.string().min(1).max(64)).max(30),
  staffAvailableSlotIds: z.array(z.string().min(1).max(64)).min(1).max(100),
  rooms: z
    .array(roomCandidateSchema)
    .min(1)
    .max(50)
    .refine((v) => new Set(v.map((r) => r.roomId)).size === v.length, "Duplicate room"),
  useR38OptimalRoomFit: z.boolean().default(true),
  r22RebacChecked: z.literal(false).default(false),
  r03EventTopic: z.string().min(1).max(128).default("r03.resource_booking.confirmed.v1"),
  idempotencyKey: z.string().min(4).optional(),
  resourceNodes: z.array(z.string()).optional(),
  resourceEdges: z.array(z.object({ from: z.string(), to: z.string() })).optional(),
});

const resourceBookingUpdateSchema = z.object({
  id: z.string().min(1),
  expectedVersion: z.number().int().min(1),
  status: z.enum(["ACTIVE", "RELEASED", "DEGRADED_FALLBACK"]).optional(),
  r22RebacChecked: z.never().optional(),
});

type RoomCandidateInput = z.infer<typeof roomCandidateSchema>;
type ResourceBookingCreateInput = z.infer<typeof resourceBookingCreateSchema>;
type ResourceBookingUpdateInput = z.infer<typeof resourceBookingUpdateSchema>;

interface ResourceRoomBookingPrismaDeps {
  prisma: Pick<AlcalenBatch10PrismaClient, "alcalenResourceBookingGraphF47" | "alcalenUsageLedger">;
  resolveAuth: (req: {
    headers: Record<string, string | string[] | undefined>;
    requestedTenantId?: string;
    requiredRoles?: readonly AlcalenRole[];
  }) => Promise<GuardDecision>;
  signingSecret: string;
  circuitBreaker?: TenantCircuitBreaker;
  rateLimiter?: TenantTokenBucketLimiter;
}

interface ResourceIntersectionResult {
  selectedRoomId: string | null;
  selectedSlotId: string | null;
  precomputedConflictFreeSlots: string[];
  conflictCount: number;
  conflictFree100Pct: boolean;
  roomFitWasteSeats: number;
}

function solveOptimalResourceIntersection(input: {
  attendeeCount: number;
  requiredEquipment: readonly string[];
  staffAvailableSlotIds: readonly string[];
  rooms: readonly RoomCandidateInput[];
  useR38OptimalRoomFit: boolean;
}): ResourceIntersectionResult {
  const staffSlots = new Set(input.staffAvailableSlotIds);
  const qualifying: Array<{ room: RoomCandidateInput; sharedSlots: string[]; wasteSeats: number }> = [];

  for (const room of input.rooms) {
    if (room.capacity < input.attendeeCount) {
      continue;
    }
    const roomEquip = new Set(room.equipmentTags);
    const hasAllEquip = input.requiredEquipment.every((eq) => roomEquip.has(eq));
    if (!hasAllEquip) {
      continue;
    }
    const sharedSlots = room.availableSlotIds.filter((slot) => staffSlots.has(slot));
    if (sharedSlots.length === 0) {
      continue;
    }
    qualifying.push({
      room,
      sharedSlots,
      wasteSeats: room.capacity - input.attendeeCount,
    });
  }

  if (qualifying.length === 0) {
    return {
      selectedRoomId: null,
      selectedSlotId: null,
      precomputedConflictFreeSlots: [],
      conflictCount: 1,
      conflictFree100Pct: false,
      roomFitWasteSeats: 0,
    };
  }

  if (input.useR38OptimalRoomFit) {
    qualifying.sort((a, b) => a.wasteSeats - b.wasteSeats || b.sharedSlots.length - a.sharedSlots.length);
  }
  const winner = qualifying[0];
  return {
    selectedRoomId: winner.room.roomId,
    selectedSlotId: winner.sharedSlots[0] ?? null,
    precomputedConflictFreeSlots: winner.sharedSlots,
    conflictCount: 0,
    conflictFree100Pct: true,
    roomFitWasteSeats: winner.wasteSeats,
  };
}

function createResourceRoomBookingPrismaRouteHandlers(deps: ResourceRoomBookingPrismaDeps) {
  class DecisionRepository extends PrismaAlcalenStateRepository {
    override async updateWithOptimisticLock(
      params: Parameters<PrismaAlcalenStateRepository["updateWithOptimisticLock"]>[0]
    ) {
      const row = await this.findActiveById(params.tenantId, params.id);
      if (!row) return { updated: false, reason: "NOT_FOUND" } as const;
      if (row.version !== params.expectedVersion || row.status === "RELEASED")
        return { updated: false, reason: "VERSION_CONFLICT" } as const;
      if (params.status === "RELEASED")
        return super.updateWithOptimisticLock({
          ...params,
          payload: {
            selectedRoomId: null,
            selectedSlotId: null,
            precomputedConflictFreeSlots: [],
            conflictFree100Pct: false,
            roomFitWasteSeats: null,
            graphDigest: null,
            r22RebacChecked: false,
          },
        });
      return super.updateWithOptimisticLock(params);
    }
  }
  const repository = new DecisionRepository(
    "R18-F47",
    deps.prisma.alcalenResourceBookingGraphF47,
    deps.prisma.alcalenUsageLedger
  );

  return createAlcalenFeatureRouteHandlers<ResourceBookingCreateInput, ResourceBookingUpdateInput>({
    featureId: "R18-F47",
    eventType: "com.meridian.r18.resource_room_equipment_booking.v1",
    routePath: "/api/v2/alcalen/resource-room-equipment-booking",
    repository,
    resolveAuth: deps.resolveAuth,
    signingSecret: deps.signingSecret,
    createSchema: resourceBookingCreateSchema,
    updateSchema: resourceBookingUpdateSchema,
    circuitBreaker: deps.circuitBreaker,
    rateLimiter: deps.rateLimiter,
    extractDag: (input) =>
      input.resourceNodes && input.resourceEdges
        ? { nodes: input.resourceNodes, edges: input.resourceEdges }
        : null,
    computeDomainPayload: (input, actor) => {
      const intersection = solveOptimalResourceIntersection({
        attendeeCount: input.attendeeCount,
        requiredEquipment: input.requiredEquipment,
        staffAvailableSlotIds: input.staffAvailableSlotIds,
        rooms: input.rooms,
        useR38OptimalRoomFit: input.useR38OptimalRoomFit,
      });
      const graphDigest = createHash("sha256")
        .update(
          JSON.stringify([
            actor.tenantId,
            input.locationId,
            input.rebacLocationPolicyId,
            intersection.selectedRoomId,
            intersection.selectedSlotId,
          ])
        )
        .digest("hex");

      return {
        locationId: input.locationId,
        rebacLocationPolicyId: input.rebacLocationPolicyId,
        r22RebacChecked: input.r22RebacChecked,
        r03EventTopic: input.r03EventTopic,
        attendeeCount: input.attendeeCount,
        requiredEquipment: input.requiredEquipment,
        useR38OptimalRoomFit: input.useR38OptimalRoomFit,
        selectedRoomId: intersection.selectedRoomId,
        selectedSlotId: intersection.selectedSlotId,
        precomputedConflictFreeSlots: intersection.precomputedConflictFreeSlots,
        conflictCount: intersection.conflictCount,
        conflictFree100Pct: intersection.conflictFree100Pct,
        roomFitWasteSeats: intersection.roomFitWasteSeats,
        graphDigest,
      };
    },
  });
}

export {
  createResourceRoomBookingPrismaRouteHandlers,
  resourceBookingCreateSchema,
  resourceBookingUpdateSchema,
  solveOptimalResourceIntersection,
};
export type {
  ResourceBookingCreateInput,
  ResourceBookingUpdateInput,
  ResourceIntersectionResult,
  ResourceRoomBookingPrismaDeps,
  RoomCandidateInput,
};
