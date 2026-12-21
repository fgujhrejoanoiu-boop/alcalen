-- Alcalen Batch 14 (R18-F66..R18-F70) exact IF NOT EXISTS migration

CREATE TABLE IF NOT EXISTS "alcalen_collective_poll_consensus_f66" (
  "id" TEXT NOT NULL,
  "tenantId" TEXT NOT NULL,
  "idempotencyKey" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'ACTIVE',
  "version" INTEGER NOT NULL DEFAULT 1,
  "payloadJson" TEXT NOT NULL,
  "auditChecksum" TEXT NOT NULL,
  "deletedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "alcalen_collective_poll_consensus_f66_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "alcalen_collective_poll_consensus_f66_tenantId_idempotencyKey_key" ON "alcalen_collective_poll_consensus_f66"("tenantId", "idempotencyKey");
CREATE INDEX IF NOT EXISTS "alcalen_collective_poll_consensus_f66_tenantId_status_idx" ON "alcalen_collective_poll_consensus_f66"("tenantId", "status");
CREATE INDEX IF NOT EXISTS "alcalen_collective_poll_consensus_f66_tenantId_updatedAt_idx" ON "alcalen_collective_poll_consensus_f66"("tenantId", "updatedAt");

CREATE TABLE IF NOT EXISTS "alcalen_workflow_trigger_bridges_f67" (
  "id" TEXT NOT NULL,
  "tenantId" TEXT NOT NULL,
  "idempotencyKey" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'ACTIVE',
  "version" INTEGER NOT NULL DEFAULT 1,
  "payloadJson" TEXT NOT NULL,
  "auditChecksum" TEXT NOT NULL,
  "deletedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "alcalen_workflow_trigger_bridges_f67_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "alcalen_workflow_trigger_bridges_f67_tenantId_idempotencyKey_key" ON "alcalen_workflow_trigger_bridges_f67"("tenantId", "idempotencyKey");
CREATE INDEX IF NOT EXISTS "alcalen_workflow_trigger_bridges_f67_tenantId_status_idx" ON "alcalen_workflow_trigger_bridges_f67"("tenantId", "status");
CREATE INDEX IF NOT EXISTS "alcalen_workflow_trigger_bridges_f67_tenantId_updatedAt_idx" ON "alcalen_workflow_trigger_bridges_f67"("tenantId", "updatedAt");

CREATE TABLE IF NOT EXISTS "alcalen_conversion_noshow_bi_f68" (
  "id" TEXT NOT NULL,
  "tenantId" TEXT NOT NULL,
  "idempotencyKey" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'ACTIVE',
  "version" INTEGER NOT NULL DEFAULT 1,
  "payloadJson" TEXT NOT NULL,
  "auditChecksum" TEXT NOT NULL,
  "deletedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "alcalen_conversion_noshow_bi_f68_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "alcalen_conversion_noshow_bi_f68_tenantId_idempotencyKey_key" ON "alcalen_conversion_noshow_bi_f68"("tenantId", "idempotencyKey");
CREATE INDEX IF NOT EXISTS "alcalen_conversion_noshow_bi_f68_tenantId_status_idx" ON "alcalen_conversion_noshow_bi_f68"("tenantId", "status");
CREATE INDEX IF NOT EXISTS "alcalen_conversion_noshow_bi_f68_tenantId_updatedAt_idx" ON "alcalen_conversion_noshow_bi_f68"("tenantId", "updatedAt");

CREATE TABLE IF NOT EXISTS "alcalen_agentic_scheduling_mcp_f69" (
  "id" TEXT NOT NULL,
  "tenantId" TEXT NOT NULL,
  "idempotencyKey" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'ACTIVE',
  "version" INTEGER NOT NULL DEFAULT 1,
  "payloadJson" TEXT NOT NULL,
  "auditChecksum" TEXT NOT NULL,
  "deletedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "alcalen_agentic_scheduling_mcp_f69_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "alcalen_agentic_scheduling_mcp_f69_tenantId_idempotencyKey_key" ON "alcalen_agentic_scheduling_mcp_f69"("tenantId", "idempotencyKey");
CREATE INDEX IF NOT EXISTS "alcalen_agentic_scheduling_mcp_f69_tenantId_status_idx" ON "alcalen_agentic_scheduling_mcp_f69"("tenantId", "status");
CREATE INDEX IF NOT EXISTS "alcalen_agentic_scheduling_mcp_f69_tenantId_updatedAt_idx" ON "alcalen_agentic_scheduling_mcp_f69"("tenantId", "updatedAt");

CREATE TABLE IF NOT EXISTS "alcalen_custom_domain_mailers_f70" (
  "id" TEXT NOT NULL,
  "tenantId" TEXT NOT NULL,
  "idempotencyKey" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'ACTIVE',
  "version" INTEGER NOT NULL DEFAULT 1,
  "payloadJson" TEXT NOT NULL,
  "auditChecksum" TEXT NOT NULL,
  "deletedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "alcalen_custom_domain_mailers_f70_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "alcalen_custom_domain_mailers_f70_tenantId_idempotencyKey_key" ON "alcalen_custom_domain_mailers_f70"("tenantId", "idempotencyKey");
CREATE INDEX IF NOT EXISTS "alcalen_custom_domain_mailers_f70_tenantId_status_idx" ON "alcalen_custom_domain_mailers_f70"("tenantId", "status");
CREATE INDEX IF NOT EXISTS "alcalen_custom_domain_mailers_f70_tenantId_updatedAt_idx" ON "alcalen_custom_domain_mailers_f70"("tenantId", "updatedAt");
