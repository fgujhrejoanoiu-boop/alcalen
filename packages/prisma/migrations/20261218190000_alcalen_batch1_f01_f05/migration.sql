-- Alcalen Batch 1 (R18-F01..R18-F05) + Immutable Usage Ledger
-- Exact idempotent PostgreSQL DDL matching packages/prisma/schema.prisma

CREATE TABLE IF NOT EXISTS "alcalen_core_f01_state_f01" (
  "id" TEXT NOT NULL,
  "tenant_id" TEXT NOT NULL,
  "idempotency_key" TEXT NOT NULL,
  "status" TEXT NOT NULL,
  "version" INTEGER NOT NULL DEFAULT 1,
  "payload_json" TEXT NOT NULL,
  "audit_checksum" TEXT NOT NULL,
  "deleted_at" TIMESTAMP(3),
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "alcalen_core_f01_state_f01_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "alcalen_core_f01_tenant_idem_idx"
  ON "alcalen_core_f01_state_f01"("tenant_id", "idempotency_key");
CREATE INDEX IF NOT EXISTS "alcalen_core_f01_tenant_status_idx"
  ON "alcalen_core_f01_state_f01"("tenant_id", "status", "deleted_at");

CREATE TABLE IF NOT EXISTS "alcalen_core_f02_state_f02" (
  "id" TEXT NOT NULL,
  "tenant_id" TEXT NOT NULL,
  "idempotency_key" TEXT NOT NULL,
  "status" TEXT NOT NULL,
  "version" INTEGER NOT NULL DEFAULT 1,
  "payload_json" TEXT NOT NULL,
  "audit_checksum" TEXT NOT NULL,
  "deleted_at" TIMESTAMP(3),
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "alcalen_core_f02_state_f02_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "alcalen_core_f02_tenant_idem_idx"
  ON "alcalen_core_f02_state_f02"("tenant_id", "idempotency_key");
CREATE INDEX IF NOT EXISTS "alcalen_core_f02_tenant_status_idx"
  ON "alcalen_core_f02_state_f02"("tenant_id", "status", "deleted_at");

CREATE TABLE IF NOT EXISTS "alcalen_core_f03_state_f03" (
  "id" TEXT NOT NULL,
  "tenant_id" TEXT NOT NULL,
  "idempotency_key" TEXT NOT NULL,
  "status" TEXT NOT NULL,
  "version" INTEGER NOT NULL DEFAULT 1,
  "payload_json" TEXT NOT NULL,
  "audit_checksum" TEXT NOT NULL,
  "deleted_at" TIMESTAMP(3),
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "alcalen_core_f03_state_f03_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "alcalen_core_f03_tenant_idem_idx"
  ON "alcalen_core_f03_state_f03"("tenant_id", "idempotency_key");
CREATE INDEX IF NOT EXISTS "alcalen_core_f03_tenant_status_idx"
  ON "alcalen_core_f03_state_f03"("tenant_id", "status", "deleted_at");

CREATE TABLE IF NOT EXISTS "alcalen_core_f04_state_f04" (
  "id" TEXT NOT NULL,
  "tenant_id" TEXT NOT NULL,
  "idempotency_key" TEXT NOT NULL,
  "status" TEXT NOT NULL,
  "version" INTEGER NOT NULL DEFAULT 1,
  "payload_json" TEXT NOT NULL,
  "audit_checksum" TEXT NOT NULL,
  "deleted_at" TIMESTAMP(3),
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "alcalen_core_f04_state_f04_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "alcalen_core_f04_tenant_idem_idx"
  ON "alcalen_core_f04_state_f04"("tenant_id", "idempotency_key");
CREATE INDEX IF NOT EXISTS "alcalen_core_f04_tenant_status_idx"
  ON "alcalen_core_f04_state_f04"("tenant_id", "status", "deleted_at");

CREATE TABLE IF NOT EXISTS "alcalen_core_f05_state_f05" (
  "id" TEXT NOT NULL,
  "tenant_id" TEXT NOT NULL,
  "idempotency_key" TEXT NOT NULL,
  "status" TEXT NOT NULL,
  "version" INTEGER NOT NULL DEFAULT 1,
  "payload_json" TEXT NOT NULL,
  "audit_checksum" TEXT NOT NULL,
  "deleted_at" TIMESTAMP(3),
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "alcalen_core_f05_state_f05_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "alcalen_core_f05_tenant_idem_idx"
  ON "alcalen_core_f05_state_f05"("tenant_id", "idempotency_key");
CREATE INDEX IF NOT EXISTS "alcalen_core_f05_tenant_status_idx"
  ON "alcalen_core_f05_state_f05"("tenant_id", "status", "deleted_at");

CREATE TABLE IF NOT EXISTS "alcalen_usage_ledger" (
  "id" TEXT NOT NULL,
  "tenant_id" TEXT NOT NULL,
  "feature_id" TEXT NOT NULL,
  "operation" TEXT NOT NULL,
  "units_consumed" INTEGER NOT NULL,
  "latency_ms" DOUBLE PRECISION NOT NULL,
  "checksum" TEXT NOT NULL,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "alcalen_usage_ledger_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "alcalen_usage_ledger_tenant_feature_idx"
  ON "alcalen_usage_ledger"("tenant_id", "feature_id", "created_at");
