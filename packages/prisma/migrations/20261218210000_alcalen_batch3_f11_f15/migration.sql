-- Alcalen Batch 3 (R18-F11..R18-F15) Normalized Tenant-Scoped State Tables
-- Idempotent PostgreSQL migration with composite tenant indexes & optimistic locking

CREATE TABLE IF NOT EXISTS "alcalen_telemetry_slo_windows_f11" (
  "id" TEXT NOT NULL,
  "tenantId" TEXT NOT NULL,
  "idempotencyKey" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'ACTIVE',
  "version" INTEGER NOT NULL DEFAULT 1,
  "payloadJson" TEXT NOT NULL,
  "auditChecksum" TEXT NOT NULL,
  "deletedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "alcalen_telemetry_slo_windows_f11_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "alcalen_telemetry_slo_windows_f11_tenantId_idempotencyKey_key"
  ON "alcalen_telemetry_slo_windows_f11"("tenantId", "idempotencyKey");
CREATE INDEX IF NOT EXISTS "alcalen_telemetry_slo_windows_f11_tenantId_status_idx"
  ON "alcalen_telemetry_slo_windows_f11"("tenantId", "status");
CREATE INDEX IF NOT EXISTS "alcalen_telemetry_slo_windows_f11_tenantId_updatedAt_idx"
  ON "alcalen_telemetry_slo_windows_f11"("tenantId", "updatedAt");

CREATE TABLE IF NOT EXISTS "alcalen_mcp_tool_invocations_f12" (
  "id" TEXT NOT NULL,
  "tenantId" TEXT NOT NULL,
  "idempotencyKey" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'ACTIVE',
  "version" INTEGER NOT NULL DEFAULT 1,
  "payloadJson" TEXT NOT NULL,
  "auditChecksum" TEXT NOT NULL,
  "deletedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "alcalen_mcp_tool_invocations_f12_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "alcalen_mcp_tool_invocations_f12_tenantId_idempotencyKey_key"
  ON "alcalen_mcp_tool_invocations_f12"("tenantId", "idempotencyKey");
CREATE INDEX IF NOT EXISTS "alcalen_mcp_tool_invocations_f12_tenantId_status_idx"
  ON "alcalen_mcp_tool_invocations_f12"("tenantId", "status");
CREATE INDEX IF NOT EXISTS "alcalen_mcp_tool_invocations_f12_tenantId_updatedAt_idx"
  ON "alcalen_mcp_tool_invocations_f12"("tenantId", "updatedAt");

CREATE TABLE IF NOT EXISTS "alcalen_cloudevents_outbox_f13" (
  "id" TEXT NOT NULL,
  "tenantId" TEXT NOT NULL,
  "idempotencyKey" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'ACTIVE',
  "version" INTEGER NOT NULL DEFAULT 1,
  "payloadJson" TEXT NOT NULL,
  "auditChecksum" TEXT NOT NULL,
  "deletedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "alcalen_cloudevents_outbox_f13_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "alcalen_cloudevents_outbox_f13_tenantId_idempotencyKey_key"
  ON "alcalen_cloudevents_outbox_f13"("tenantId", "idempotencyKey");
CREATE INDEX IF NOT EXISTS "alcalen_cloudevents_outbox_f13_tenantId_status_idx"
  ON "alcalen_cloudevents_outbox_f13"("tenantId", "status");
CREATE INDEX IF NOT EXISTS "alcalen_cloudevents_outbox_f13_tenantId_updatedAt_idx"
  ON "alcalen_cloudevents_outbox_f13"("tenantId", "updatedAt");

CREATE TABLE IF NOT EXISTS "alcalen_search_sync_checkpoints_f14" (
  "id" TEXT NOT NULL,
  "tenantId" TEXT NOT NULL,
  "idempotencyKey" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'ACTIVE',
  "version" INTEGER NOT NULL DEFAULT 1,
  "payloadJson" TEXT NOT NULL,
  "auditChecksum" TEXT NOT NULL,
  "deletedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "alcalen_search_sync_checkpoints_f14_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "alcalen_search_sync_checkpoints_f14_tenantId_idempotencyKey_key"
  ON "alcalen_search_sync_checkpoints_f14"("tenantId", "idempotencyKey");
CREATE INDEX IF NOT EXISTS "alcalen_search_sync_checkpoints_f14_tenantId_status_idx"
  ON "alcalen_search_sync_checkpoints_f14"("tenantId", "status");
CREATE INDEX IF NOT EXISTS "alcalen_search_sync_checkpoints_f14_tenantId_updatedAt_idx"
  ON "alcalen_search_sync_checkpoints_f14"("tenantId", "updatedAt");

CREATE TABLE IF NOT EXISTS "alcalen_ci_quality_snapshots_f15" (
  "id" TEXT NOT NULL,
  "tenantId" TEXT NOT NULL,
  "idempotencyKey" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'ACTIVE',
  "version" INTEGER NOT NULL DEFAULT 1,
  "payloadJson" TEXT NOT NULL,
  "auditChecksum" TEXT NOT NULL,
  "deletedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "alcalen_ci_quality_snapshots_f15_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "alcalen_ci_quality_snapshots_f15_tenantId_idempotencyKey_key"
  ON "alcalen_ci_quality_snapshots_f15"("tenantId", "idempotencyKey");
CREATE INDEX IF NOT EXISTS "alcalen_ci_quality_snapshots_f15_tenantId_status_idx"
  ON "alcalen_ci_quality_snapshots_f15"("tenantId", "status");
CREATE INDEX IF NOT EXISTS "alcalen_ci_quality_snapshots_f15_tenantId_updatedAt_idx"
  ON "alcalen_ci_quality_snapshots_f15"("tenantId", "updatedAt");
