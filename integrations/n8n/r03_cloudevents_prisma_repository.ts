import { createHash, createHmac } from "node:crypto";
import { z } from "zod";
import type { AlcalenRole, GuardDecision } from "../../apps/api/v2/src/modules/alcalen/alcalen-auth";
import type { AlcalenBatch3PrismaClient } from "../../apps/api/v2/src/modules/alcalen/alcalen-prisma-types";
import type {
  TenantCircuitBreaker,
  TenantTokenBucketLimiter,
} from "../../apps/api/v2/src/modules/alcalen/alcalen-resilience";
import {
  createAlcalenFeatureRouteHandlers,
  PrismaAlcalenStateRepository,
} from "../../apps/api/v2/src/modules/alcalen/alcalen-route-handler";

const OUTBOX_BATCH_STATES = ["ENQUEUED", "DISPATCHED", "DEAD_LETTER"] as const;
type OutboxBatchState = (typeof OUTBOX_BATCH_STATES)[number];

const r03CloudEventsCreateSchema = z
  .object({
    workflowId: z.string().min(2),
    targetBridge: z.enum(["n8n", "temporal", "inngest", "webhook"]),
    source: z.string().min(2).default("/alcalen/workflows/cloudevents-bridge"),
    eventType: z.string().min(3).default("com.meridian.r18.r03_cloudevents_durable_workflow_bridge.v1"),
    eventData: z.record(z.unknown()).default({}),
    eventTimeIso: z.string().datetime().optional(),
    outboxState: z.literal("ENQUEUED").optional(),
    attempt: z.number().int().min(1).max(20).default(1),
    maxAttempts: z.number().int().min(1).max(20).default(5),
    baseDelayMs: z.number().int().min(100).max(60_000).default(1000),
    maxDelayMs: z.number().int().min(1000).max(3_600_000).default(60_000),
    batchSize: z.number().int().min(1).max(500).default(25),
    idempotencyKey: z.string().min(4).optional(),
    workflowNodes: z.array(z.string().min(1)).optional(),
    workflowEdges: z.array(z.object({ from: z.string().min(1), to: z.string().min(1) })).optional(),
  })
  .refine(
    (input) => input.attempt <= input.maxAttempts && input.baseDelayMs <= input.maxDelayMs,
    "Invalid retry limits"
  );

const r03CloudEventsUpdateSchema = z.object({
  id: z.string().min(1),
  expectedVersion: z.number().int().min(1),
  status: z.enum(["ACTIVE", "ENQUEUED", "DEAD_LETTER", "DEGRADED_FALLBACK"]).optional(),
  outboxState: z.enum(["ENQUEUED", "DEAD_LETTER"]).optional(),
  attempt: z.number().int().min(1).max(20).optional(),
  deadLetterReason: z.string().min(2).max(500).optional(),
});

type R03CloudEventsCreateInput = z.infer<typeof r03CloudEventsCreateSchema>;
type R03CloudEventsUpdateInput = z.infer<typeof r03CloudEventsUpdateSchema>;

interface R03CloudEventsPrismaDeps {
  prisma: Pick<AlcalenBatch3PrismaClient, "alcalenCloudeventsOutboxF13" | "alcalenUsageLedger">;
  resolveAuth: (req: {
    headers: Record<string, string | string[] | undefined>;
    requestedTenantId?: string;
    requiredRoles?: readonly AlcalenRole[];
  }) => Promise<GuardDecision>;
  signingSecret: string;
  circuitBreaker?: TenantCircuitBreaker;
  rateLimiter?: TenantTokenBucketLimiter;
}

interface OutboxCloudEventRecord {
  specversion: "1.0";
  id: string;
  source: string;
  type: string;
  subject: string;
  datacontenttype: "application/json";
  time: string;
  tenantid: string;
  data: Record<string, unknown>;
  signature: string;
}

interface RetryBackoffStep {
  attempt: number;
  delayMs: number;
}

function computeDeterministicBackoffMs(
  seed: string,
  attempt: number,
  baseDelayMs = 1000,
  maxDelayMs = 60_000
): number {
  const safeAttempt = Math.max(1, Math.floor(attempt));
  const exponentialDelay = Math.min(maxDelayMs, baseDelayMs * 2 ** (safeAttempt - 1));
  const digest = createHash("sha256").update(`${seed}:attempt:${safeAttempt}`, "utf8").digest();
  const jitterFraction = (digest.readUInt32BE(0) / 0xffffffff) * 0.25;
  return Math.min(maxDelayMs, Math.round(exponentialDelay * (1 + jitterFraction)));
}

function buildRetryBackoffSchedule(
  seed: string,
  maxAttempts: number,
  baseDelayMs = 1000,
  maxDelayMs = 60_000
): RetryBackoffStep[] {
  const steps: RetryBackoffStep[] = [];
  const total = Math.max(1, Math.min(20, Math.floor(maxAttempts)));
  for (let attempt = 1; attempt <= total; attempt += 1) {
    steps.push({
      attempt,
      delayMs: computeDeterministicBackoffMs(seed, attempt, baseDelayMs, maxDelayMs),
    });
  }
  return steps;
}

function resolveOutboxBatchState(
  attempt: number,
  maxAttempts: number,
  requestedState?: OutboxBatchState
): OutboxBatchState {
  if (requestedState === "DISPATCHED" || requestedState === "DEAD_LETTER") {
    return requestedState;
  }
  if (attempt >= maxAttempts) {
    return "DEAD_LETTER";
  }
  return requestedState ?? "ENQUEUED";
}

function buildOutboxCloudEvent(params: {
  tenantId: string;
  workflowId: string;
  source: string;
  type: string;
  data: Record<string, unknown>;
  signingSecret: string;
  timeIso?: string;
}): OutboxCloudEventRecord {
  const time = params.timeIso ?? new Date().toISOString();
  const idDigest = createHash("sha256")
    .update(
      JSON.stringify([params.tenantId, params.workflowId, params.type, time, params.source, params.data]),
      "utf8"
    )
    .digest("hex");
  const id = `ce-${idDigest.slice(0, 24)}`;
  const canonical = JSON.stringify({
    specversion: "1.0",
    id,
    source: params.source,
    type: params.type,
    subject: params.workflowId,
    datacontenttype: "application/json",
    time,
    tenantid: params.tenantId,
    data: params.data,
  });
  const signature = createHmac("sha256", params.signingSecret).update(canonical, "utf8").digest("hex");
  return {
    specversion: "1.0",
    id,
    source: params.source,
    type: params.type,
    subject: params.workflowId,
    datacontenttype: "application/json",
    time,
    tenantid: params.tenantId,
    data: params.data,
    signature,
  };
}

function createR03CloudEventsPrismaRouteHandlers(deps: R03CloudEventsPrismaDeps) {
  class OutboxRepository extends PrismaAlcalenStateRepository {
    override async updateWithOptimisticLock(
      params: Parameters<PrismaAlcalenStateRepository["updateWithOptimisticLock"]>[0]
    ) {
      const row = await this.findActiveById(params.tenantId, params.id);
      if (!row) return { updated: false, reason: "NOT_FOUND" } as const;
      const previous = JSON.parse(row.payloadJson);
      const batch = previous.pollingBatch;
      const conflict = { updated: false, reason: "VERSION_CONFLICT" } as const;
      if (
        row.version !== params.expectedVersion ||
        previous.outboxState === "DEAD_LETTER" ||
        previous.outboxState === "DISPATCHED"
      )
        return conflict;
      const requested = params.payload.outboxState ?? params.status;
      if (params.status && params.payload.outboxState && params.status !== params.payload.outboxState)
        return conflict;
      const attempt = Number(params.payload.attempt ?? batch.attempt);
      if (attempt < batch.attempt || attempt > batch.attempt + 1 || attempt > batch.maxAttempts)
        return conflict;
      const exhausted = attempt >= batch.maxAttempts || requested === "DEAD_LETTER";
      if (params.payload.deadLetterReason !== undefined && !exhausted) return conflict;
      const state = exhausted ? "DEAD_LETTER" : "ENQUEUED";
      const delay = exhausted ? 0 : previous.retrySchedule[attempt - 1]?.delayMs;
      if (!Number.isFinite(delay)) return conflict;
      return super.updateWithOptimisticLock({
        ...params,
        status: exhausted ? "DEAD_LETTER" : (params.status ?? state),
        payload: {
          outboxState: state,
          pollingBatch: { ...batch, state, attempt, nextRetryDelayMs: delay },
          deadLetterReason: params.payload.deadLetterReason ?? null,
        },
      });
    }
  }
  const repository = new OutboxRepository(
    "R18-F13",
    deps.prisma.alcalenCloudeventsOutboxF13,
    deps.prisma.alcalenUsageLedger
  );

  const handlers = createAlcalenFeatureRouteHandlers<R03CloudEventsCreateInput, R03CloudEventsUpdateInput>({
    featureId: "R18-F13",
    eventType: "com.meridian.r18.r03_cloudevents_durable_workflow_bridge.v1",
    routePath: "/api/v2/alcalen/r03-cloudevents-durable-workflow-bridge",
    repository,
    resolveAuth: deps.resolveAuth,
    signingSecret: deps.signingSecret,
    createSchema: r03CloudEventsCreateSchema,
    updateSchema: r03CloudEventsUpdateSchema,
    circuitBreaker: deps.circuitBreaker,
    rateLimiter: deps.rateLimiter,
    extractDag: (input) =>
      input.workflowNodes && input.workflowEdges
        ? { nodes: input.workflowNodes, edges: input.workflowEdges }
        : null,
    computeDomainPayload: (input, actor, degraded) => {
      const seed = `${actor.tenantId}:${input.workflowId}:${input.targetBridge}`;
      const outboxState = resolveOutboxBatchState(input.attempt, input.maxAttempts, input.outboxState);
      const retrySchedule = buildRetryBackoffSchedule(
        seed,
        input.maxAttempts,
        input.baseDelayMs,
        input.maxDelayMs
      );
      const nextRetryDelayMs =
        outboxState === "ENQUEUED"
          ? computeDeterministicBackoffMs(seed, input.attempt, input.baseDelayMs, input.maxDelayMs)
          : 0;
      const cloudEvent = buildOutboxCloudEvent({
        tenantId: actor.tenantId,
        workflowId: input.workflowId,
        source: input.source,
        type: input.eventType,
        data: input.eventData,
        signingSecret: deps.signingSecret,
        timeIso: input.eventTimeIso,
      });
      return {
        contractVersion: "contracts.workflow.cloudevents.v1",
        workflowId: input.workflowId,
        targetBridge: input.targetBridge,
        outboxState,
        pollingBatch: {
          state: outboxState,
          batchSize: input.batchSize,
          attempt: input.attempt,
          maxAttempts: input.maxAttempts,
          nextRetryDelayMs,
        },
        retrySchedule,
        cloudEvent,
        degradedFallback: degraded,
      };
    },
  });

  return {
    ...handlers,
    handleGet: handlers.GET,
    handlePost: handlers.POST,
    handlePatch: handlers.PATCH,
    handleDelete: handlers.DELETE,
  };
}

export {
  buildOutboxCloudEvent,
  buildRetryBackoffSchedule,
  computeDeterministicBackoffMs,
  createR03CloudEventsPrismaRouteHandlers,
  OUTBOX_BATCH_STATES,
  r03CloudEventsCreateSchema,
  r03CloudEventsUpdateSchema,
  resolveOutboxBatchState,
};
export type {
  OutboxBatchState,
  OutboxCloudEventRecord,
  R03CloudEventsCreateInput,
  R03CloudEventsPrismaDeps,
  R03CloudEventsUpdateInput,
  RetryBackoffStep,
};
