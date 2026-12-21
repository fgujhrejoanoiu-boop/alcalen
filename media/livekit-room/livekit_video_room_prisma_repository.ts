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

const fallbackProviderSchema = z.enum(["google_meet", "zoom"]);

const liveKitVideoRoomCreateSchema = z.object({
  bookingId: z.string().min(1).max(128),
  roomName: z.string().regex(/^[a-zA-Z0-9._-]{1,128}$/),
  e2eeEnabled: z.boolean().default(true),
  sipDialInEnabled: z.boolean().default(true),
  r10TranscriptionEnabled: z.boolean().default(false),
  r04RecordingConsent: z.boolean().default(false),
  r27Healthy: z.boolean().default(true),
  fallbackProvider: fallbackProviderSchema.default("google_meet"),
  roomMintLatencyMs: z.number().min(0).max(30000).default(45),
  idempotencyKey: z.string().min(4).optional(),
  mediaNodes: z.array(z.string()).optional(),
  mediaEdges: z.array(z.object({ from: z.string(), to: z.string() })).optional(),
});

const liveKitVideoRoomUpdateSchema = z.object({
  id: z.string().min(1),
  expectedVersion: z.number().int().min(1),
  status: z.enum(["ACTIVE", "PAUSED", "FALLBACK_ACTIVE", "ENDED", "DEGRADED_FALLBACK"]).optional(),
  r27Healthy: z.never().optional(),
  r04RecordingConsent: z.literal(false).optional(),
  r10TranscriptionEnabled: z.literal(false).optional(),
  fallbackProvider: z.never().optional(),
});

type FallbackProvider = z.infer<typeof fallbackProviderSchema>;
type LiveKitVideoRoomCreateInput = z.infer<typeof liveKitVideoRoomCreateSchema>;
type LiveKitVideoRoomUpdateInput = z.infer<typeof liveKitVideoRoomUpdateSchema>;

interface LiveKitRoomPlan {
  bookingId: string;
  roomName: string;
  activeProvider: "livekit_r27" | FallbackProvider;
  fallbackProvider: FallbackProvider;
  fallbackActivated: boolean;
  e2eeEnabled: boolean;
  sipDialInEnabled: boolean;
  sipDialInActive: boolean;
  sipUri: string | null;
  r10TranscriptionEnabled: boolean;
  r04RecordingConsent: boolean;
  transcriptionActive: boolean;
  r27Healthy: boolean;
  roomMintLatencyMs: number;
  slaCompliant: boolean;
  roomConfigDigest: string;
}

interface LiveKitVideoRoomPrismaDeps {
  prisma: Pick<AlcalenBatch10PrismaClient, "alcalenLiveKitVideoRoomF50" | "alcalenUsageLedger">;
  resolveAuth: (req: {
    headers: Record<string, string | string[] | undefined>;
    requestedTenantId?: string;
    requiredRoles?: readonly AlcalenRole[];
  }) => Promise<GuardDecision>;
  signingSecret: string;
  circuitBreaker?: TenantCircuitBreaker;
  rateLimiter?: TenantTokenBucketLimiter;
}

const ROOM_MINT_SLA_MS = 200;

function mintLiveKitRoomPlan(
  input: Pick<
    LiveKitVideoRoomCreateInput,
    | "bookingId"
    | "roomName"
    | "e2eeEnabled"
    | "sipDialInEnabled"
    | "r10TranscriptionEnabled"
    | "r04RecordingConsent"
    | "r27Healthy"
    | "fallbackProvider"
    | "roomMintLatencyMs"
  >
): LiveKitRoomPlan {
  const fallbackActivated = !input.r27Healthy;
  const activeProvider: "livekit_r27" | FallbackProvider = fallbackActivated
    ? input.fallbackProvider
    : "livekit_r27";
  const sipDialInActive = !fallbackActivated && input.sipDialInEnabled;
  const transcriptionActive = input.r10TranscriptionEnabled && input.r04RecordingConsent;
  const slaCompliant = input.roomMintLatencyMs < ROOM_MINT_SLA_MS;
  const sipUri = sipDialInActive ? `sip:${input.roomName}@r27.sip.alcalen.internal` : null;
  const roomConfigDigest = createHash("sha256")
    .update(
      [
        input.bookingId,
        input.roomName,
        activeProvider,
        String(input.e2eeEnabled),
        String(sipDialInActive),
        String(input.r10TranscriptionEnabled),
        String(input.r04RecordingConsent),
        String(fallbackActivated),
      ].join(":")
    )
    .digest("hex");

  return {
    bookingId: input.bookingId,
    roomName: input.roomName,
    activeProvider,
    fallbackProvider: input.fallbackProvider,
    fallbackActivated,
    e2eeEnabled: input.e2eeEnabled,
    sipDialInEnabled: input.sipDialInEnabled,
    sipDialInActive,
    sipUri,
    r10TranscriptionEnabled: input.r10TranscriptionEnabled,
    r04RecordingConsent: input.r04RecordingConsent,
    transcriptionActive,
    r27Healthy: input.r27Healthy,
    roomMintLatencyMs: input.roomMintLatencyMs,
    slaCompliant,
    roomConfigDigest,
  };
}

function createLiveKitVideoRoomPrismaRouteHandlers(deps: LiveKitVideoRoomPrismaDeps) {
  class RoomRepository extends PrismaAlcalenStateRepository {
    override async updateWithOptimisticLock(
      params: Parameters<PrismaAlcalenStateRepository["updateWithOptimisticLock"]>[0]
    ) {
      const prior = await this.findActiveById(params.tenantId, params.id);
      if (!prior) return { updated: false, reason: "NOT_FOUND" } as const;
      if (prior.status === "ENDED" || prior.version !== params.expectedVersion)
        return { updated: false, reason: "VERSION_CONFLICT" } as const;
      if (
        params.payload.r04RecordingConsent === false ||
        params.payload.r10TranscriptionEnabled === false ||
        params.status === "ENDED"
      ) {
        return super.updateWithOptimisticLock({
          ...params,
          payload: {
            ...params.payload,
            r10TranscriptionEnabled: false,
            transcriptionActive: false,
            joinTokenAttestation: null,
            roomConfigDigest: null,
            ...(params.status === "ENDED"
              ? {
                  r04RecordingConsent: false,
                  sipDialInActive: false,
                  sipDialInEnabled: false,
                  sipUri: null,
                  activeProvider: null,
                }
              : {}),
          },
        });
      }
      return super.updateWithOptimisticLock(params);
    }
  }
  const repository = new RoomRepository(
    "R18-F50",
    deps.prisma.alcalenLiveKitVideoRoomF50,
    deps.prisma.alcalenUsageLedger
  );

  return createAlcalenFeatureRouteHandlers<LiveKitVideoRoomCreateInput, LiveKitVideoRoomUpdateInput>({
    featureId: "R18-F50",
    eventType: "com.meridian.r18.native_r27_livekit_video_room_embed.v1",
    routePath: "/api/v2/alcalen/native-r27-livekit-video-room-embed",
    repository,
    resolveAuth: deps.resolveAuth,
    signingSecret: deps.signingSecret,
    createSchema: liveKitVideoRoomCreateSchema,
    updateSchema: liveKitVideoRoomUpdateSchema,
    circuitBreaker: deps.circuitBreaker,
    rateLimiter: deps.rateLimiter,
    extractDag: (input) =>
      input.mediaNodes && input.mediaEdges ? { nodes: input.mediaNodes, edges: input.mediaEdges } : null,
    computeDomainPayload: (input, actor, degraded) => {
      const plan = mintLiveKitRoomPlan(input);
      const effectiveFallbackActivated = plan.fallbackActivated || degraded;
      const effectiveProvider = effectiveFallbackActivated ? input.fallbackProvider : "livekit_r27";
      const joinTokenAttestation = createHmac("sha256", deps.signingSecret)
        .update(
          [
            actor.tenantId,
            actor.actorId,
            input.bookingId,
            input.roomName,
            effectiveProvider,
            plan.roomConfigDigest,
          ].join(":")
        )
        .digest("hex");

      return {
        contractVersion: "internal.media.v1",
        bookingId: plan.bookingId,
        roomName: plan.roomName,
        activeProvider: effectiveProvider,
        fallbackProvider: plan.fallbackProvider,
        fallbackActivated: effectiveFallbackActivated,
        e2eeEnabled: plan.e2eeEnabled,
        sipDialInEnabled: plan.sipDialInEnabled,
        sipDialInActive: !effectiveFallbackActivated && input.sipDialInEnabled,
        sipUri: effectiveFallbackActivated ? null : plan.sipUri,
        r10TranscriptionEnabled: plan.r10TranscriptionEnabled,
        r04RecordingConsent: plan.r04RecordingConsent,
        transcriptionActive: !effectiveFallbackActivated && plan.transcriptionActive,
        r27Healthy: plan.r27Healthy,
        roomMintLatencyMs: plan.roomMintLatencyMs,
        slaCompliant: plan.slaCompliant,
        roomConfigDigest: plan.roomConfigDigest,
        joinTokenAttestation,
        degradedFallback: degraded,
      };
    },
  });
}

export {
  createLiveKitVideoRoomPrismaRouteHandlers,
  liveKitVideoRoomCreateSchema,
  liveKitVideoRoomUpdateSchema,
  mintLiveKitRoomPlan,
};
export type {
  FallbackProvider,
  LiveKitRoomPlan,
  LiveKitVideoRoomCreateInput,
  LiveKitVideoRoomPrismaDeps,
  LiveKitVideoRoomUpdateInput,
};
