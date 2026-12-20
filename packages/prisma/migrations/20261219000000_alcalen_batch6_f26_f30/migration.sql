-- Alcalen Batch 6 (R18-F26..R18-F30) Normalized Tenant-Scoped State Tables
-- Idempotent PostgreSQL migration with composite tenant indexes & optimistic locking

CREATE TABLE IF NOT EXISTS "alcalen_comms_delivery_log_f26" (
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
  CONSTRAINT "alcalen_comms_delivery_log_f26_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "alcalen_comms_delivery_log_f26_tenantId_idempotencyKey_key"
  ON "alcalen_comms_delivery_log_f26"("tenantId", "idempotencyKey");
CREATE INDEX IF NOT EXISTS "alcalen_comms_delivery_log_f26_tenantId_status_idx"
  ON "alcalen_comms_delivery_log_f26"("tenantId", "status");
CREATE INDEX IF NOT EXISTS "alcalen_comms_delivery_log_f26_tenantId_updatedAt_idx"
  ON "alcalen_comms_delivery_log_f26"("tenantId", "updatedAt");

CREATE TABLE IF NOT EXISTS "alcalen_enterprise_scim_sync_f27" (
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
  CONSTRAINT "alcalen_enterprise_scim_sync_f27_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "alcalen_enterprise_scim_sync_f27_tenantId_idempotencyKey_key"
  ON "alcalen_enterprise_scim_sync_f27"("tenantId", "idempotencyKey");
CREATE INDEX IF NOT EXISTS "alcalen_enterprise_scim_sync_f27_tenantId_status_idx"
  ON "alcalen_enterprise_scim_sync_f27"("tenantId", "status");
CREATE INDEX IF NOT EXISTS "alcalen_enterprise_scim_sync_f27_tenantId_updatedAt_idx"
  ON "alcalen_enterprise_scim_sync_f27"("tenantId", "updatedAt");

CREATE TABLE IF NOT EXISTS "alcalen_graph_sync_entities_f28" (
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
  CONSTRAINT "alcalen_graph_sync_entities_f28_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "alcalen_graph_sync_entities_f28_tenantId_idempotencyKey_key"
  ON "alcalen_graph_sync_entities_f28"("tenantId", "idempotencyKey");
CREATE INDEX IF NOT EXISTS "alcalen_graph_sync_entities_f28_tenantId_status_idx"
  ON "alcalen_graph_sync_entities_f28"("tenantId", "status");
CREATE INDEX IF NOT EXISTS "alcalen_graph_sync_entities_f28_tenantId_updatedAt_idx"
  ON "alcalen_graph_sync_entities_f28"("tenantId", "updatedAt");

CREATE TABLE IF NOT EXISTS "alcalen_audio_media_sessions_f29" (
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
  CONSTRAINT "alcalen_audio_media_sessions_f29_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "alcalen_audio_media_sessions_f29_tenantId_idempotencyKey_key"
  ON "alcalen_audio_media_sessions_f29"("tenantId", "idempotencyKey");
CREATE INDEX IF NOT EXISTS "alcalen_audio_media_sessions_f29_tenantId_status_idx"
  ON "alcalen_audio_media_sessions_f29"("tenantId", "status");
CREATE INDEX IF NOT EXISTS "alcalen_audio_media_sessions_f29_tenantId_updatedAt_idx"
  ON "alcalen_audio_media_sessions_f29"("tenantId", "updatedAt");

CREATE TABLE IF NOT EXISTS "alcalen_ocr_extraction_jobs_f30" (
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
  CONSTRAINT "alcalen_ocr_extraction_jobs_f30_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "alcalen_ocr_extraction_jobs_f30_tenantId_idempotencyKey_key"
  ON "alcalen_ocr_extraction_jobs_f30"("tenantId", "idempotencyKey");
CREATE INDEX IF NOT EXISTS "alcalen_ocr_extraction_jobs_f30_tenantId_status_idx"
  ON "alcalen_ocr_extraction_jobs_f30"("tenantId", "status");
CREATE INDEX IF NOT EXISTS "alcalen_ocr_extraction_jobs_f30_tenantId_updatedAt_idx"
  ON "alcalen_ocr_extraction_jobs_f30"("tenantId", "updatedAt");
