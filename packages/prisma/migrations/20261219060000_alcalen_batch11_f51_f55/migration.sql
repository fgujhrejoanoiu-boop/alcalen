-- Alcalen Batch 11 (R18-F51..R18-F55) Normalized Tenant-Scoped State Tables
-- Idempotent PostgreSQL migration with composite tenant indexes & optimistic locking

CREATE TABLE IF NOT EXISTS "alcalen_email_edge_negotiators_f51" (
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
  CONSTRAINT "alcalen_email_edge_negotiators_f51_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "alcalen_email_edge_negotiators_f51_tenantId_idempotencyKey_key"
  ON "alcalen_email_edge_negotiators_f51"("tenantId", "idempotencyKey");
CREATE INDEX IF NOT EXISTS "alcalen_email_edge_negotiators_f51_tenantId_status_idx"
  ON "alcalen_email_edge_negotiators_f51"("tenantId", "status");
CREATE INDEX IF NOT EXISTS "alcalen_email_edge_negotiators_f51_tenantId_updatedAt_idx"
  ON "alcalen_email_edge_negotiators_f51"("tenantId", "updatedAt");

CREATE TABLE IF NOT EXISTS "alcalen_attribution_utm_captures_f52" (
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
  CONSTRAINT "alcalen_attribution_utm_captures_f52_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "alcalen_attribution_utm_captures_f52_tenantId_idempotencyKey_key"
  ON "alcalen_attribution_utm_captures_f52"("tenantId", "idempotencyKey");
CREATE INDEX IF NOT EXISTS "alcalen_attribution_utm_captures_f52_tenantId_status_idx"
  ON "alcalen_attribution_utm_captures_f52"("tenantId", "status");
CREATE INDEX IF NOT EXISTS "alcalen_attribution_utm_captures_f52_tenantId_updatedAt_idx"
  ON "alcalen_attribution_utm_captures_f52"("tenantId", "updatedAt");

CREATE TABLE IF NOT EXISTS "alcalen_dynamic_calendar_overlays_f53" (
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
  CONSTRAINT "alcalen_dynamic_calendar_overlays_f53_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "alcalen_dynamic_calendar_overlays_f53_tenantId_idempotencyKey_key"
  ON "alcalen_dynamic_calendar_overlays_f53"("tenantId", "idempotencyKey");
CREATE INDEX IF NOT EXISTS "alcalen_dynamic_calendar_overlays_f53_tenantId_status_idx"
  ON "alcalen_dynamic_calendar_overlays_f53"("tenantId", "status");
CREATE INDEX IF NOT EXISTS "alcalen_dynamic_calendar_overlays_f53_tenantId_updatedAt_idx"
  ON "alcalen_dynamic_calendar_overlays_f53"("tenantId", "updatedAt");

CREATE TABLE IF NOT EXISTS "alcalen_smart_waitlist_backfills_f54" (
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
  CONSTRAINT "alcalen_smart_waitlist_backfills_f54_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "alcalen_smart_waitlist_backfills_f54_tenantId_idempotencyKey_key"
  ON "alcalen_smart_waitlist_backfills_f54"("tenantId", "idempotencyKey");
CREATE INDEX IF NOT EXISTS "alcalen_smart_waitlist_backfills_f54_tenantId_status_idx"
  ON "alcalen_smart_waitlist_backfills_f54"("tenantId", "status");
CREATE INDEX IF NOT EXISTS "alcalen_smart_waitlist_backfills_f54_tenantId_updatedAt_idx"
  ON "alcalen_smart_waitlist_backfills_f54"("tenantId", "updatedAt");

CREATE TABLE IF NOT EXISTS "alcalen_hipaa_zero_pii_masks_f55" (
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
  CONSTRAINT "alcalen_hipaa_zero_pii_masks_f55_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "alcalen_hipaa_zero_pii_masks_f55_tenantId_idempotencyKey_key"
  ON "alcalen_hipaa_zero_pii_masks_f55"("tenantId", "idempotencyKey");
CREATE INDEX IF NOT EXISTS "alcalen_hipaa_zero_pii_masks_f55_tenantId_status_idx"
  ON "alcalen_hipaa_zero_pii_masks_f55"("tenantId", "status");
CREATE INDEX IF NOT EXISTS "alcalen_hipaa_zero_pii_masks_f55_tenantId_updatedAt_idx"
  ON "alcalen_hipaa_zero_pii_masks_f55"("tenantId", "updatedAt");
