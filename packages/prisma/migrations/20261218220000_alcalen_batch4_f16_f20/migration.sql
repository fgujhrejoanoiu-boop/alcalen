-- Alcalen Batch 4 (R18-F16..R18-F20) Normalized Tenant-Scoped State Tables
-- Idempotent PostgreSQL migration with composite tenant indexes & optimistic locking

CREATE TABLE IF NOT EXISTS "alcalen_api_key_grants_f16" (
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
  CONSTRAINT "alcalen_api_key_grants_f16_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "alcalen_api_key_grants_f16_tenantId_idempotencyKey_key"
  ON "alcalen_api_key_grants_f16"("tenantId", "idempotencyKey");
CREATE INDEX IF NOT EXISTS "alcalen_api_key_grants_f16_tenantId_status_idx"
  ON "alcalen_api_key_grants_f16"("tenantId", "status");
CREATE INDEX IF NOT EXISTS "alcalen_api_key_grants_f16_tenantId_updatedAt_idx"
  ON "alcalen_api_key_grants_f16"("tenantId", "updatedAt");

CREATE TABLE IF NOT EXISTS "alcalen_storage_partition_catalog_f17" (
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
  CONSTRAINT "alcalen_storage_partition_catalog_f17_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "alcalen_storage_partition_catalog_f17_tenantId_idempotencyKey_key"
  ON "alcalen_storage_partition_catalog_f17"("tenantId", "idempotencyKey");
CREATE INDEX IF NOT EXISTS "alcalen_storage_partition_catalog_f17_tenantId_status_idx"
  ON "alcalen_storage_partition_catalog_f17"("tenantId", "status");
CREATE INDEX IF NOT EXISTS "alcalen_storage_partition_catalog_f17_tenantId_updatedAt_idx"
  ON "alcalen_storage_partition_catalog_f17"("tenantId", "updatedAt");

CREATE TABLE IF NOT EXISTS "alcalen_security_audit_ledger_f18" (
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
  CONSTRAINT "alcalen_security_audit_ledger_f18_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "alcalen_security_audit_ledger_f18_tenantId_idempotencyKey_key"
  ON "alcalen_security_audit_ledger_f18"("tenantId", "idempotencyKey");
CREATE INDEX IF NOT EXISTS "alcalen_security_audit_ledger_f18_tenantId_status_idx"
  ON "alcalen_security_audit_ledger_f18"("tenantId", "status");
CREATE INDEX IF NOT EXISTS "alcalen_security_audit_ledger_f18_tenantId_updatedAt_idx"
  ON "alcalen_security_audit_ledger_f18"("tenantId", "updatedAt");

CREATE TABLE IF NOT EXISTS "alcalen_onboarding_progress_f19" (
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
  CONSTRAINT "alcalen_onboarding_progress_f19_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "alcalen_onboarding_progress_f19_tenantId_idempotencyKey_key"
  ON "alcalen_onboarding_progress_f19"("tenantId", "idempotencyKey");
CREATE INDEX IF NOT EXISTS "alcalen_onboarding_progress_f19_tenantId_status_idx"
  ON "alcalen_onboarding_progress_f19"("tenantId", "status");
CREATE INDEX IF NOT EXISTS "alcalen_onboarding_progress_f19_tenantId_updatedAt_idx"
  ON "alcalen_onboarding_progress_f19"("tenantId", "updatedAt");

CREATE TABLE IF NOT EXISTS "alcalen_billing_entitlements_f20" (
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
  CONSTRAINT "alcalen_billing_entitlements_f20_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "alcalen_billing_entitlements_f20_tenantId_idempotencyKey_key"
  ON "alcalen_billing_entitlements_f20"("tenantId", "idempotencyKey");
CREATE INDEX IF NOT EXISTS "alcalen_billing_entitlements_f20_tenantId_status_idx"
  ON "alcalen_billing_entitlements_f20"("tenantId", "status");
CREATE INDEX IF NOT EXISTS "alcalen_billing_entitlements_f20_tenantId_updatedAt_idx"
  ON "alcalen_billing_entitlements_f20"("tenantId", "updatedAt");
