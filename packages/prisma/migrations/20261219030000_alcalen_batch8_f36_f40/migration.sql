-- Alcalen Batch 8 (R18-F36..R18-F40) Normalized Tenant-Scoped State Tables
-- Idempotent PostgreSQL migration with composite tenant indexes & optimistic locking

CREATE TABLE IF NOT EXISTS "alcalen_regional_shard_directory_f36" (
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
  CONSTRAINT "alcalen_regional_shard_directory_f36_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "alcalen_regional_shard_directory_f36_tenantId_idempotencyKey_key"
  ON "alcalen_regional_shard_directory_f36"("tenantId", "idempotencyKey");
CREATE INDEX IF NOT EXISTS "alcalen_regional_shard_directory_f36_tenantId_status_idx"
  ON "alcalen_regional_shard_directory_f36"("tenantId", "status");
CREATE INDEX IF NOT EXISTS "alcalen_regional_shard_directory_f36_tenantId_updatedAt_idx"
  ON "alcalen_regional_shard_directory_f36"("tenantId", "updatedAt");

CREATE TABLE IF NOT EXISTS "alcalen_ecosystem_federation_links_f37" (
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
  CONSTRAINT "alcalen_ecosystem_federation_links_f37_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "alcalen_ecosystem_federation_links_f37_tenantId_idempotencyKey_key"
  ON "alcalen_ecosystem_federation_links_f37"("tenantId", "idempotencyKey");
CREATE INDEX IF NOT EXISTS "alcalen_ecosystem_federation_links_f37_tenantId_status_idx"
  ON "alcalen_ecosystem_federation_links_f37"("tenantId", "status");
CREATE INDEX IF NOT EXISTS "alcalen_ecosystem_federation_links_f37_tenantId_updatedAt_idx"
  ON "alcalen_ecosystem_federation_links_f37"("tenantId", "updatedAt");

CREATE TABLE IF NOT EXISTS "alcalen_web_workspace_sessions_f38" (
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
  CONSTRAINT "alcalen_web_workspace_sessions_f38_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "alcalen_web_workspace_sessions_f38_tenantId_idempotencyKey_key"
  ON "alcalen_web_workspace_sessions_f38"("tenantId", "idempotencyKey");
CREATE INDEX IF NOT EXISTS "alcalen_web_workspace_sessions_f38_tenantId_status_idx"
  ON "alcalen_web_workspace_sessions_f38"("tenantId", "status");
CREATE INDEX IF NOT EXISTS "alcalen_web_workspace_sessions_f38_tenantId_updatedAt_idx"
  ON "alcalen_web_workspace_sessions_f38"("tenantId", "updatedAt");

CREATE TABLE IF NOT EXISTS "alcalen_desktop_sync_state_f39" (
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
  CONSTRAINT "alcalen_desktop_sync_state_f39_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "alcalen_desktop_sync_state_f39_tenantId_idempotencyKey_key"
  ON "alcalen_desktop_sync_state_f39"("tenantId", "idempotencyKey");
CREATE INDEX IF NOT EXISTS "alcalen_desktop_sync_state_f39_tenantId_status_idx"
  ON "alcalen_desktop_sync_state_f39"("tenantId", "status");
CREATE INDEX IF NOT EXISTS "alcalen_desktop_sync_state_f39_tenantId_updatedAt_idx"
  ON "alcalen_desktop_sync_state_f39"("tenantId", "updatedAt");

CREATE TABLE IF NOT EXISTS "alcalen_platform_integration_bindings_f40" (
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
  CONSTRAINT "alcalen_platform_integration_bindings_f40_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "alcalen_platform_integration_bindings_f40_tenantId_idempotencyKey_key"
  ON "alcalen_platform_integration_bindings_f40"("tenantId", "idempotencyKey");
CREATE INDEX IF NOT EXISTS "alcalen_platform_integration_bindings_f40_tenantId_status_idx"
  ON "alcalen_platform_integration_bindings_f40"("tenantId", "status");
CREATE INDEX IF NOT EXISTS "alcalen_platform_integration_bindings_f40_tenantId_updatedAt_idx"
  ON "alcalen_platform_integration_bindings_f40"("tenantId", "updatedAt");
