-- Alcalen Batch 12 (R18-F56..R18-F60) Normalized Tenant-Scoped State Tables
-- Idempotent PostgreSQL migration with composite tenant indexes & optimistic locking

CREATE TABLE IF NOT EXISTS "alcalen_pre_booking_nda_gates_f56" (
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
  CONSTRAINT "alcalen_pre_booking_nda_gates_f56_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "alcalen_pre_booking_nda_gates_f56_tenantId_idempotencyKey_key"
  ON "alcalen_pre_booking_nda_gates_f56"("tenantId", "idempotencyKey");
CREATE INDEX IF NOT EXISTS "alcalen_pre_booking_nda_gates_f56_tenantId_status_idx"
  ON "alcalen_pre_booking_nda_gates_f56"("tenantId", "status");
CREATE INDEX IF NOT EXISTS "alcalen_pre_booking_nda_gates_f56_tenantId_updatedAt_idx"
  ON "alcalen_pre_booking_nda_gates_f56"("tenantId", "updatedAt");

CREATE TABLE IF NOT EXISTS "alcalen_recurring_package_credits_f57" (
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
  CONSTRAINT "alcalen_recurring_package_credits_f57_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "alcalen_recurring_package_credits_f57_tenantId_idempotencyKey_key"
  ON "alcalen_recurring_package_credits_f57"("tenantId", "idempotencyKey");
CREATE INDEX IF NOT EXISTS "alcalen_recurring_package_credits_f57_tenantId_status_idx"
  ON "alcalen_recurring_package_credits_f57"("tenantId", "status");
CREATE INDEX IF NOT EXISTS "alcalen_recurring_package_credits_f57_tenantId_updatedAt_idx"
  ON "alcalen_recurring_package_credits_f57"("tenantId", "updatedAt");

CREATE TABLE IF NOT EXISTS "alcalen_focus_time_clusterings_f58" (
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
  CONSTRAINT "alcalen_focus_time_clusterings_f58_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "alcalen_focus_time_clusterings_f58_tenantId_idempotencyKey_key"
  ON "alcalen_focus_time_clusterings_f58"("tenantId", "idempotencyKey");
CREATE INDEX IF NOT EXISTS "alcalen_focus_time_clusterings_f58_tenantId_status_idx"
  ON "alcalen_focus_time_clusterings_f58"("tenantId", "status");
CREATE INDEX IF NOT EXISTS "alcalen_focus_time_clusterings_f58_tenantId_updatedAt_idx"
  ON "alcalen_focus_time_clusterings_f58"("tenantId", "updatedAt");

CREATE TABLE IF NOT EXISTS "alcalen_live_instant_call_queues_f59" (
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
  CONSTRAINT "alcalen_live_instant_call_queues_f59_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "alcalen_live_instant_call_queues_f59_tenantId_idempotencyKey_key"
  ON "alcalen_live_instant_call_queues_f59"("tenantId", "idempotencyKey");
CREATE INDEX IF NOT EXISTS "alcalen_live_instant_call_queues_f59_tenantId_status_idx"
  ON "alcalen_live_instant_call_queues_f59"("tenantId", "status");
CREATE INDEX IF NOT EXISTS "alcalen_live_instant_call_queues_f59_tenantId_updatedAt_idx"
  ON "alcalen_live_instant_call_queues_f59"("tenantId", "updatedAt");

CREATE TABLE IF NOT EXISTS "alcalen_exec_delegate_proxies_f60" (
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
  CONSTRAINT "alcalen_exec_delegate_proxies_f60_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "alcalen_exec_delegate_proxies_f60_tenantId_idempotencyKey_key"
  ON "alcalen_exec_delegate_proxies_f60"("tenantId", "idempotencyKey");
CREATE INDEX IF NOT EXISTS "alcalen_exec_delegate_proxies_f60_tenantId_status_idx"
  ON "alcalen_exec_delegate_proxies_f60"("tenantId", "status");
CREATE INDEX IF NOT EXISTS "alcalen_exec_delegate_proxies_f60_tenantId_updatedAt_idx"
  ON "alcalen_exec_delegate_proxies_f60"("tenantId", "updatedAt");
