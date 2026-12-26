import { z } from "zod";

const WeightedHostCandidateSchema = z.object({
  hostId: z.string().min(1).max(128),
  weight: z.number().int().min(1).max(1000),
  activeLoad: z.number().int().min(0),
  maxCapacity: z.number().int().min(1),
  avgResponseMs: z.number().nonnegative(),
  healthy: z.boolean(),
});

const RoutingDagStageSchema = z.object({
  stageId: z.string().min(1).max(64),
  dependsOn: z.array(z.string().min(1).max(64)).max(16),
  priority: z.number().int().min(0).max(100),
});

const WeightedRoutingRequestSchema = z.object({
  schemaVersion: z.literal("internal.core.v1"),
  idempotencyKey: z.string().min(8).max(256),
  queueName: z.string().min(1).max(128),
  slaDeadlineMs: z.number().int().min(10).max(60_000),
  candidates: z.array(WeightedHostCandidateSchema).min(1).max(100),
  stages: z.array(RoutingDagStageSchema).min(1).max(32),
  expectedVersion: z.number().int().min(1).optional(),
});

const WeightedRoutingUpdateSchema = z.object({
  status: z.enum(["ROUTED", "DEGRADED_FALLBACK", "SLA_BREACHED", "CANCELLED"]),
  expectedVersion: z.number().int().min(1),
  reason: z.string().min(1).max(256).optional(),
});

const WeightedRoutingStatusSchema = z.enum([
  "PENDING",
  "ROUTED",
  "DEGRADED_FALLBACK",
  "SLA_BREACHED",
  "CANCELLED",
]);

const WeightedRoutingStateSchema = z.object({
  id: z.string().uuid(),
  tenantId: z.string().min(1),
  idempotencyKey: z.string().min(8),
  version: z.number().int().min(1),
  status: WeightedRoutingStatusSchema,
  selectedHostId: z.string().nullable(),
  orderedStageIds: z.array(z.string()),
  slaDeadlineMs: z.number().int().positive(),
  measuredLatencyMs: z.number().nonnegative(),
  fallbackUsed: z.boolean(),
  payloadJson: z.string(),
  auditChecksum: z.string().length(64),
  eventType: z.literal("com.meridian.r18.weighted_round_robin_sla_routing.v1"),
  createdAt: z.string(),
  updatedAt: z.string(),
});

type WeightedHostCandidate = z.infer<typeof WeightedHostCandidateSchema>;
type RoutingDagStage = z.infer<typeof RoutingDagStageSchema>;
type WeightedRoutingRequest = z.infer<typeof WeightedRoutingRequestSchema>;
type WeightedRoutingUpdate = z.infer<typeof WeightedRoutingUpdateSchema>;
type WeightedRoutingStatus = z.infer<typeof WeightedRoutingStatusSchema>;
type WeightedRoutingState = z.infer<typeof WeightedRoutingStateSchema>;

interface WeightedRoutingStreamEvent {
  sequence: number;
  stage: "validated" | "dag_compiled" | "pool_evaluated" | "persisted";
  tenantId: string;
  stateId: string;
  timestamp: string;
  fallbackUsed: boolean;
}

export {
  RoutingDagStageSchema,
  WeightedHostCandidateSchema,
  WeightedRoutingRequestSchema,
  WeightedRoutingStateSchema,
  WeightedRoutingStatusSchema,
  WeightedRoutingUpdateSchema,
};
export type {
  RoutingDagStage,
  WeightedHostCandidate,
  WeightedRoutingRequest,
  WeightedRoutingState,
  WeightedRoutingStatus,
  WeightedRoutingStreamEvent,
  WeightedRoutingUpdate,
};
