-- Alcalen Batch 9 (R18-F41..R18-F45) Normalized Tenant-Scoped State Tables
-- Idempotent PostgreSQL migration with composite tenant indexes & optimistic locking

CREATE TABLE IF NOT EXISTS "alcalen_instant_form_concierge_f41" (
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
  CONSTRAINT "alcalen_instant_form_concierge_f41_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "alcalen_instant_form_concierge_f41_tenantId_idempotencyKey_key"
  ON "alcalen_instant_form_concierge_f41"("tenantId", "idempotencyKey");
CREATE INDEX IF NOT EXISTS "alcalen_instant_form_concierge_f41_tenantId_status_idx"
  ON "alcalen_instant_form_concierge_f41"("tenantId", "status");
CREATE INDEX IF NOT EXISTS "alcalen_instant_form_concierge_f41_tenantId_updatedAt_idx"
  ON "alcalen_instant_form_concierge_f41"("tenantId", "updatedAt");

CREATE TABLE IF NOT EXISTS "alcalen_territory_route_rules_f42" (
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
  CONSTRAINT "alcalen_territory_route_rules_f42_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "alcalen_territory_route_rules_f42_tenantId_idempotencyKey_key"
  ON "alcalen_territory_route_rules_f42"("tenantId", "idempotencyKey");
CREATE INDEX IF NOT EXISTS "alcalen_territory_route_rules_f42_tenantId_status_idx"
  ON "alcalen_territory_route_rules_f42"("tenantId", "status");
CREATE INDEX IF NOT EXISTS "alcalen_territory_route_rules_f42_tenantId_updatedAt_idx"
  ON "alcalen_territory_route_rules_f42"("tenantId", "updatedAt");

CREATE TABLE IF NOT EXISTS "alcalen_weighted_round_robin_queues_f43" (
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
  CONSTRAINT "alcalen_weighted_round_robin_queues_f43_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "alcalen_weighted_round_robin_queues_f43_tenantId_idempotencyKey_key"
  ON "alcalen_weighted_round_robin_queues_f43"("tenantId", "idempotencyKey");
CREATE INDEX IF NOT EXISTS "alcalen_weighted_round_robin_queues_f43_tenantId_status_idx"
  ON "alcalen_weighted_round_robin_queues_f43"("tenantId", "status");
CREATE INDEX IF NOT EXISTS "alcalen_weighted_round_robin_queues_f43_tenantId_updatedAt_idx"
  ON "alcalen_weighted_round_robin_queues_f43"("tenantId", "updatedAt");

CREATE TABLE IF NOT EXISTS "alcalen_interview_loop_plans_f44" (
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
  CONSTRAINT "alcalen_interview_loop_plans_f44_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "alcalen_interview_loop_plans_f44_tenantId_idempotencyKey_key"
  ON "alcalen_interview_loop_plans_f44"("tenantId", "idempotencyKey");
CREATE INDEX IF NOT EXISTS "alcalen_interview_loop_plans_f44_tenantId_status_idx"
  ON "alcalen_interview_loop_plans_f44"("tenantId", "status");
CREATE INDEX IF NOT EXISTS "alcalen_interview_loop_plans_f44_tenantId_updatedAt_idx"
  ON "alcalen_interview_loop_plans_f44"("tenantId", "updatedAt");

CREATE TABLE IF NOT EXISTS "alcalen_scheduling_atom_configs_f45" (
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
  CONSTRAINT "alcalen_scheduling_atom_configs_f45_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "alcalen_scheduling_atom_configs_f45_tenantId_idempotencyKey_key"
  ON "alcalen_scheduling_atom_configs_f45"("tenantId", "idempotencyKey");
CREATE INDEX IF NOT EXISTS "alcalen_scheduling_atom_configs_f45_tenantId_status_idx"
  ON "alcalen_scheduling_atom_configs_f45"("tenantId", "status");
CREATE INDEX IF NOT EXISTS "alcalen_scheduling_atom_configs_f45_tenantId_updatedAt_idx"
  ON "alcalen_scheduling_atom_configs_f45"("tenantId", "updatedAt");
