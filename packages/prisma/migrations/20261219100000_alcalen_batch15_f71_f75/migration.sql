-- Alcalen Batch 15 (R18-F71..R18-F75) exact IF NOT EXISTS migration

CREATE TABLE IF NOT EXISTS "alcalen_regional_data_residency_f71" (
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
  CONSTRAINT "alcalen_regional_data_residency_f71_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "alcalen_regional_data_residency_f71_tenantId_idempotencyKey_key" ON "alcalen_regional_data_residency_f71"("tenantId", "idempotencyKey");
CREATE INDEX IF NOT EXISTS "alcalen_regional_data_residency_f71_tenantId_status_idx" ON "alcalen_regional_data_residency_f71"("tenantId", "status");
CREATE INDEX IF NOT EXISTS "alcalen_regional_data_residency_f71_tenantId_updatedAt_idx" ON "alcalen_regional_data_residency_f71"("tenantId", "updatedAt");

CREATE TABLE IF NOT EXISTS "alcalen_dynamic_seating_classes_f72" (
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
  CONSTRAINT "alcalen_dynamic_seating_classes_f72_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "alcalen_dynamic_seating_classes_f72_tenantId_idempotencyKey_key" ON "alcalen_dynamic_seating_classes_f72"("tenantId", "idempotencyKey");
CREATE INDEX IF NOT EXISTS "alcalen_dynamic_seating_classes_f72_tenantId_status_idx" ON "alcalen_dynamic_seating_classes_f72"("tenantId", "status");
CREATE INDEX IF NOT EXISTS "alcalen_dynamic_seating_classes_f72_tenantId_updatedAt_idx" ON "alcalen_dynamic_seating_classes_f72"("tenantId", "updatedAt");

CREATE TABLE IF NOT EXISTS "alcalen_ooo_auto_reassign_handoffs_f73" (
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
  CONSTRAINT "alcalen_ooo_auto_reassign_handoffs_f73_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "alcalen_ooo_auto_reassign_handoffs_f73_tenantId_idempotencyKey_key" ON "alcalen_ooo_auto_reassign_handoffs_f73"("tenantId", "idempotencyKey");
CREATE INDEX IF NOT EXISTS "alcalen_ooo_auto_reassign_handoffs_f73_tenantId_status_idx" ON "alcalen_ooo_auto_reassign_handoffs_f73"("tenantId", "status");
CREATE INDEX IF NOT EXISTS "alcalen_ooo_auto_reassign_handoffs_f73_tenantId_updatedAt_idx" ON "alcalen_ooo_auto_reassign_handoffs_f73"("tenantId", "updatedAt");

CREATE TABLE IF NOT EXISTS "alcalen_active_user_fair_billing_f74" (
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
  CONSTRAINT "alcalen_active_user_fair_billing_f74_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "alcalen_active_user_fair_billing_f74_tenantId_idempotencyKey_key" ON "alcalen_active_user_fair_billing_f74"("tenantId", "idempotencyKey");
CREATE INDEX IF NOT EXISTS "alcalen_active_user_fair_billing_f74_tenantId_status_idx" ON "alcalen_active_user_fair_billing_f74"("tenantId", "status");
CREATE INDEX IF NOT EXISTS "alcalen_active_user_fair_billing_f74_tenantId_updatedAt_idx" ON "alcalen_active_user_fair_billing_f74"("tenantId", "updatedAt");

CREATE TABLE IF NOT EXISTS "alcalen_air_gapped_enterprise_kits_f75" (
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
  CONSTRAINT "alcalen_air_gapped_enterprise_kits_f75_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "alcalen_air_gapped_enterprise_kits_f75_tenantId_idempotencyKey_key" ON "alcalen_air_gapped_enterprise_kits_f75"("tenantId", "idempotencyKey");
CREATE INDEX IF NOT EXISTS "alcalen_air_gapped_enterprise_kits_f75_tenantId_status_idx" ON "alcalen_air_gapped_enterprise_kits_f75"("tenantId", "status");
CREATE INDEX IF NOT EXISTS "alcalen_air_gapped_enterprise_kits_f75_tenantId_updatedAt_idx" ON "alcalen_air_gapped_enterprise_kits_f75"("tenantId", "updatedAt");
