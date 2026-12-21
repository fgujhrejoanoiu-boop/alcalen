-- Alcalen Batch 10 (R18-F46..R18-F50) Normalized Tenant-Scoped State Tables
-- Idempotent PostgreSQL migration with composite tenant indexes & optimistic locking

CREATE TABLE IF NOT EXISTS "alcalen_calendar_sync_connections_f46" (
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
  CONSTRAINT "alcalen_calendar_sync_connections_f46_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "alcalen_calendar_sync_connections_f46_tenantId_idempotencyKey_key"
  ON "alcalen_calendar_sync_connections_f46"("tenantId", "idempotencyKey");
CREATE INDEX IF NOT EXISTS "alcalen_calendar_sync_connections_f46_tenantId_status_idx"
  ON "alcalen_calendar_sync_connections_f46"("tenantId", "status");
CREATE INDEX IF NOT EXISTS "alcalen_calendar_sync_connections_f46_tenantId_updatedAt_idx"
  ON "alcalen_calendar_sync_connections_f46"("tenantId", "updatedAt");

CREATE TABLE IF NOT EXISTS "alcalen_resource_booking_graphs_f47" (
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
  CONSTRAINT "alcalen_resource_booking_graphs_f47_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "alcalen_resource_booking_graphs_f47_tenantId_idempotencyKey_key"
  ON "alcalen_resource_booking_graphs_f47"("tenantId", "idempotencyKey");
CREATE INDEX IF NOT EXISTS "alcalen_resource_booking_graphs_f47_tenantId_status_idx"
  ON "alcalen_resource_booking_graphs_f47"("tenantId", "status");
CREATE INDEX IF NOT EXISTS "alcalen_resource_booking_graphs_f47_tenantId_updatedAt_idx"
  ON "alcalen_resource_booking_graphs_f47"("tenantId", "updatedAt");

CREATE TABLE IF NOT EXISTS "alcalen_no_show_card_holds_f48" (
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
  CONSTRAINT "alcalen_no_show_card_holds_f48_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "alcalen_no_show_card_holds_f48_tenantId_idempotencyKey_key"
  ON "alcalen_no_show_card_holds_f48"("tenantId", "idempotencyKey");
CREATE INDEX IF NOT EXISTS "alcalen_no_show_card_holds_f48_tenantId_status_idx"
  ON "alcalen_no_show_card_holds_f48"("tenantId", "status");
CREATE INDEX IF NOT EXISTS "alcalen_no_show_card_holds_f48_tenantId_updatedAt_idx"
  ON "alcalen_no_show_card_holds_f48"("tenantId", "updatedAt");

CREATE TABLE IF NOT EXISTS "alcalen_invoice_ninja_handoffs_f49" (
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
  CONSTRAINT "alcalen_invoice_ninja_handoffs_f49_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "alcalen_invoice_ninja_handoffs_f49_tenantId_idempotencyKey_key"
  ON "alcalen_invoice_ninja_handoffs_f49"("tenantId", "idempotencyKey");
CREATE INDEX IF NOT EXISTS "alcalen_invoice_ninja_handoffs_f49_tenantId_status_idx"
  ON "alcalen_invoice_ninja_handoffs_f49"("tenantId", "status");
CREATE INDEX IF NOT EXISTS "alcalen_invoice_ninja_handoffs_f49_tenantId_updatedAt_idx"
  ON "alcalen_invoice_ninja_handoffs_f49"("tenantId", "updatedAt");

CREATE TABLE IF NOT EXISTS "alcalen_livekit_video_rooms_f50" (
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
  CONSTRAINT "alcalen_livekit_video_rooms_f50_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "alcalen_livekit_video_rooms_f50_tenantId_idempotencyKey_key"
  ON "alcalen_livekit_video_rooms_f50"("tenantId", "idempotencyKey");
CREATE INDEX IF NOT EXISTS "alcalen_livekit_video_rooms_f50_tenantId_status_idx"
  ON "alcalen_livekit_video_rooms_f50"("tenantId", "status");
CREATE INDEX IF NOT EXISTS "alcalen_livekit_video_rooms_f50_tenantId_updatedAt_idx"
  ON "alcalen_livekit_video_rooms_f50"("tenantId", "updatedAt");
