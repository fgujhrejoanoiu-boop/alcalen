-- Alcalen Batch 7 (R18-F31..R18-F35) Normalized Tenant-Scoped State Tables
-- Idempotent PostgreSQL migration with composite tenant indexes & optimistic locking

CREATE TABLE IF NOT EXISTS "alcalen_deployment_release_meta_f31" (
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
  CONSTRAINT "alcalen_deployment_release_meta_f31_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "alcalen_deployment_release_meta_f31_tenantId_idempotencyKey_key"
  ON "alcalen_deployment_release_meta_f31"("tenantId", "idempotencyKey");
CREATE INDEX IF NOT EXISTS "alcalen_deployment_release_meta_f31_tenantId_status_idx"
  ON "alcalen_deployment_release_meta_f31"("tenantId", "status");
CREATE INDEX IF NOT EXISTS "alcalen_deployment_release_meta_f31_tenantId_updatedAt_idx"
  ON "alcalen_deployment_release_meta_f31"("tenantId", "updatedAt");

CREATE TABLE IF NOT EXISTS "alcalen_installed_extensions_f32" (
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
  CONSTRAINT "alcalen_installed_extensions_f32_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "alcalen_installed_extensions_f32_tenantId_idempotencyKey_key"
  ON "alcalen_installed_extensions_f32"("tenantId", "idempotencyKey");
CREATE INDEX IF NOT EXISTS "alcalen_installed_extensions_f32_tenantId_status_idx"
  ON "alcalen_installed_extensions_f32"("tenantId", "status");
CREATE INDEX IF NOT EXISTS "alcalen_installed_extensions_f32_tenantId_updatedAt_idx"
  ON "alcalen_installed_extensions_f32"("tenantId", "updatedAt");

CREATE TABLE IF NOT EXISTS "alcalen_i18n_override_bundles_f33" (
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
  CONSTRAINT "alcalen_i18n_override_bundles_f33_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "alcalen_i18n_override_bundles_f33_tenantId_idempotencyKey_key"
  ON "alcalen_i18n_override_bundles_f33"("tenantId", "idempotencyKey");
CREATE INDEX IF NOT EXISTS "alcalen_i18n_override_bundles_f33_tenantId_status_idx"
  ON "alcalen_i18n_override_bundles_f33"("tenantId", "status");
CREATE INDEX IF NOT EXISTS "alcalen_i18n_override_bundles_f33_tenantId_updatedAt_idx"
  ON "alcalen_i18n_override_bundles_f33"("tenantId", "updatedAt");

CREATE TABLE IF NOT EXISTS "alcalen_mobile_sync_cursors_f34" (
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
  CONSTRAINT "alcalen_mobile_sync_cursors_f34_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "alcalen_mobile_sync_cursors_f34_tenantId_idempotencyKey_key"
  ON "alcalen_mobile_sync_cursors_f34"("tenantId", "idempotencyKey");
CREATE INDEX IF NOT EXISTS "alcalen_mobile_sync_cursors_f34_tenantId_status_idx"
  ON "alcalen_mobile_sync_cursors_f34"("tenantId", "status");
CREATE INDEX IF NOT EXISTS "alcalen_mobile_sync_cursors_f34_tenantId_updatedAt_idx"
  ON "alcalen_mobile_sync_cursors_f34"("tenantId", "updatedAt");

CREATE TABLE IF NOT EXISTS "alcalen_autonomous_agent_runs_f35" (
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
  CONSTRAINT "alcalen_autonomous_agent_runs_f35_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "alcalen_autonomous_agent_runs_f35_tenantId_idempotencyKey_key"
  ON "alcalen_autonomous_agent_runs_f35"("tenantId", "idempotencyKey");
CREATE INDEX IF NOT EXISTS "alcalen_autonomous_agent_runs_f35_tenantId_status_idx"
  ON "alcalen_autonomous_agent_runs_f35"("tenantId", "status");
CREATE INDEX IF NOT EXISTS "alcalen_autonomous_agent_runs_f35_tenantId_updatedAt_idx"
  ON "alcalen_autonomous_agent_runs_f35"("tenantId", "updatedAt");
