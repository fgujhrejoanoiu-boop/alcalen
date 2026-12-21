import { createHash, createHmac } from "node:crypto";
import { z } from "zod";
import type { AlcalenRole, GuardDecision } from "../../apps/api/v2/src/modules/alcalen/alcalen-auth";
import type { AlcalenBatch6PrismaClient } from "../../apps/api/v2/src/modules/alcalen/alcalen-prisma-types";
import type {
  TenantCircuitBreaker,
  TenantTokenBucketLimiter,
} from "../../apps/api/v2/src/modules/alcalen/alcalen-resilience";
import {
  createAlcalenFeatureRouteHandlers,
  PrismaAlcalenStateRepository,
} from "../../apps/api/v2/src/modules/alcalen/alcalen-route-handler";

const VOICE_TTS_FEATURE_ID = "R18-F29";
const VOICE_TTS_EVENT_TYPE = "com.meridian.r18.r02_multilingual_tts_r10_voice_command_mode.v1";
const VOICE_TTS_ROUTE_PATH = "/api/v2/alcalen/r02-multilingual-tts-r10-voice-command-mode";
const VOICE_TTS_CONTRACT_VERSION = "contracts.audio.tts.http.v1";
const VOICE_TTS_SLA_TARGET_TTFA_MS = 220;
const BCP47_LOCALE_REGEX = /^[a-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/;

const r02VoiceTtsCreateSchema = z
  .object({
    sessionId: z.string().min(2),
    locale: z.string().regex(BCP47_LOCALE_REGEX, "locale must be a valid BCP-47 tag").default("en-US"),
    voiceProfile: z.string().min(2).default("alcalen-neural-aria-v2"),
    voiceCommandIntent: z
      .enum(["reschedule", "summarize", "book_slot", "read_agenda", "cancel_event", "dictate_note"])
      .default("read_agenda"),
    transcript: z.string().trim().min(1).max(4000),
    codec: z.enum(["opus", "pcm16"]).default("opus"),
    sampleRateHz: z.union([z.literal(16000), z.literal(24000), z.literal(48000)]).default(24000),
    vadThreshold: z.number().min(0.1).max(0.95).default(0.55),
    frameDurationMs: z.number().int().min(10).max(120).default(20),
    ttfaMs: z.number().min(0).max(30000).default(145),
    idempotencyKey: z.string().min(4).optional(),
    pipelineNodes: z.array(z.string()).optional(),
    pipelineEdges: z.array(z.object({ from: z.string(), to: z.string() })).optional(),
  })
  .refine((v) => {
    try {
      Intl.getCanonicalLocales(v.locale);
      return v.codec !== "opus" || [10, 20, 40, 60].includes(v.frameDurationMs);
    } catch {
      return false;
    }
  }, "Invalid audio frame or locale");
const r02VoiceTtsUpdateSchema = z.object({
  id: z.string().min(1),
  expectedVersion: z.number().int().min(1),
  status: z.enum(["ACTIVE", "DEGRADED_FALLBACK"]).optional(),
  ttfaMs: z.number().min(0).max(30000).optional(),
});

type R02VoiceTtsCreateInput = z.infer<typeof r02VoiceTtsCreateSchema>;
type R02VoiceTtsUpdateInput = z.infer<typeof r02VoiceTtsUpdateSchema>;

interface VadChunkPlan {
  vadThreshold: number;
  endpointSilenceMs: number;
  frameDurationMs: number;
  samplesPerFrame: number;
  bytesPerChunk: number;
  streamingChunkCount: number;
  estimatedAudioMs: number;
}

interface R02VoiceTtsPrismaDeps {
  prisma: Pick<AlcalenBatch6PrismaClient, "alcalenAudioMediaSessionF29" | "alcalenUsageLedger">;
  resolveAuth: (req: {
    headers: Record<string, string | string[] | undefined>;
    requestedTenantId?: string;
    requiredRoles?: readonly AlcalenRole[];
  }) => Promise<GuardDecision>;
  signingSecret: string;
  circuitBreaker?: TenantCircuitBreaker;
  rateLimiter?: TenantTokenBucketLimiter;
}

function computeVadChunkPlan(params: {
  transcript: string;
  codec: "opus" | "pcm16";
  sampleRateHz: 16000 | 24000 | 48000;
  vadThreshold: number;
  frameDurationMs: number;
}): VadChunkPlan {
  const words = params.transcript.trim().split(/\s+/).filter(Boolean);
  const estimatedAudioMs = Math.max(params.frameDurationMs, words.length * 380);
  const endpointSilenceMs = Math.round(300 + (1 - params.vadThreshold) * 500);
  const samplesPerFrame = Math.round((params.sampleRateHz * params.frameDurationMs) / 1000);
  const bytesPerChunk =
    params.codec === "pcm16"
      ? samplesPerFrame * 2
      : Math.max(24, Math.round((samplesPerFrame * 32000) / (params.sampleRateHz * 8)));
  const streamingChunkCount = Math.max(1, Math.ceil(estimatedAudioMs / params.frameDurationMs));

  return {
    vadThreshold: params.vadThreshold,
    endpointSilenceMs,
    frameDurationMs: params.frameDurationMs,
    samplesPerFrame,
    bytesPerChunk,
    streamingChunkCount,
    estimatedAudioMs,
  };
}

function buildVoiceTtsSessionPayload(
  input: R02VoiceTtsCreateInput,
  tenantId: string,
  signingSecret: string,
  degraded: boolean
): Record<string, unknown> {
  const chunkPlan = computeVadChunkPlan({
    transcript: input.transcript,
    codec: input.codec,
    sampleRateHz: input.sampleRateHz,
    vadThreshold: input.vadThreshold,
    frameDurationMs: input.frameDurationMs,
  });
  const transcriptDigest = createHash("sha256").update(input.transcript.trim()).digest("hex");
  const canonicalEnvelope = JSON.stringify({
    tenantId,
    contractVersion: VOICE_TTS_CONTRACT_VERSION,
    sessionId: input.sessionId,
    locale: input.locale,
    voiceProfile: input.voiceProfile,
    voiceCommandIntent: input.voiceCommandIntent,
    codec: input.codec,
    sampleRateHz: input.sampleRateHz,
    vadThreshold: input.vadThreshold,
    streamingChunkCount: chunkPlan.streamingChunkCount,
    transcriptDigest,
  });
  const audioSessionDigest = createHmac("sha256", signingSecret).update(canonicalEnvelope).digest("hex");
  const slaCompliant = input.ttfaMs < VOICE_TTS_SLA_TARGET_TTFA_MS;

  return {
    contractVersion: VOICE_TTS_CONTRACT_VERSION,
    sessionId: input.sessionId,
    locale: input.locale,
    voiceProfile: input.voiceProfile,
    voiceCommandIntent: input.voiceCommandIntent,
    codec: input.codec,
    sampleRateHz: input.sampleRateHz,
    vadEngine: "silero-vad-v5",
    vadThreshold: chunkPlan.vadThreshold,
    endpointSilenceMs: chunkPlan.endpointSilenceMs,
    frameDurationMs: chunkPlan.frameDurationMs,
    samplesPerFrame: chunkPlan.samplesPerFrame,
    bytesPerChunk: chunkPlan.bytesPerChunk,
    streamingChunkCount: chunkPlan.streamingChunkCount,
    estimatedAudioMs: chunkPlan.estimatedAudioMs,
    transcriptDigest,
    audioSessionDigest,
    contentAddressableUri: `audio://sha256/${audioSessionDigest}.${input.codec}`,
    ttfaMs: input.ttfaMs,
    slaTargetTtfaMs: VOICE_TTS_SLA_TARGET_TTFA_MS,
    slaCompliant,
    degradedFallback: degraded,
  };
}

function createR02VoiceTtsPrismaRouteHandlers(deps: R02VoiceTtsPrismaDeps) {
  class LifecycleRepository extends PrismaAlcalenStateRepository {
    override async updateWithOptimisticLock(
      params: Parameters<PrismaAlcalenStateRepository["updateWithOptimisticLock"]>[0]
    ) {
      const row = await this.findActiveById(params.tenantId, params.id);
      if (!row) return { updated: false, reason: "NOT_FOUND" } as const;
      const conflict = { updated: false, reason: "VERSION_CONFLICT" } as const;
      if (row.version !== params.expectedVersion) return conflict;
      const measurement = params.payload.ttfaMs;
      if (typeof measurement === "number")
        return super.updateWithOptimisticLock({
          ...params,
          payload: { ...params.payload, slaCompliant: measurement < 220 },
        });
      return super.updateWithOptimisticLock(params);
    }
  }
  const repository = new LifecycleRepository(
    VOICE_TTS_FEATURE_ID,
    deps.prisma.alcalenAudioMediaSessionF29,
    deps.prisma.alcalenUsageLedger
  );

  return createAlcalenFeatureRouteHandlers<R02VoiceTtsCreateInput, R02VoiceTtsUpdateInput>({
    featureId: VOICE_TTS_FEATURE_ID,
    eventType: VOICE_TTS_EVENT_TYPE,
    routePath: VOICE_TTS_ROUTE_PATH,
    repository,
    resolveAuth: deps.resolveAuth,
    signingSecret: deps.signingSecret,
    createSchema: r02VoiceTtsCreateSchema,
    updateSchema: r02VoiceTtsUpdateSchema,
    circuitBreaker: deps.circuitBreaker,
    rateLimiter: deps.rateLimiter,
    extractDag: (input) =>
      input.pipelineNodes && input.pipelineEdges
        ? { nodes: input.pipelineNodes, edges: input.pipelineEdges }
        : null,
    computeDomainPayload: (input, actor, degraded) =>
      buildVoiceTtsSessionPayload(input, actor.tenantId, deps.signingSecret, degraded),
  });
}

export {
  BCP47_LOCALE_REGEX,
  buildVoiceTtsSessionPayload,
  computeVadChunkPlan,
  createR02VoiceTtsPrismaRouteHandlers,
  r02VoiceTtsCreateSchema,
  r02VoiceTtsUpdateSchema,
  VOICE_TTS_CONTRACT_VERSION,
  VOICE_TTS_EVENT_TYPE,
  VOICE_TTS_FEATURE_ID,
  VOICE_TTS_ROUTE_PATH,
  VOICE_TTS_SLA_TARGET_TTFA_MS,
};
export type { R02VoiceTtsCreateInput, R02VoiceTtsPrismaDeps, R02VoiceTtsUpdateInput, VadChunkPlan };
