-- Alcalen Batch 2 (R18-F06..R18-F10) Production State DDL
-- Exact idempotent PostgreSQL migration matching packages/prisma/schema.prisma

CREATE TABLE IF NOT EXISTS "alcalen_core_f06_state_f06" (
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
  CONSTRAINT "alcalen_core_f06_state_f06_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "alcalen_core_f06_tenant_idem_idx"
  ON "alcalen_core_f06_state_f06"("tenant_id", "idempotency_key");
CREATE INDEX IF NOT EXISTS "alcalen_core_f06_tenant_status_idx"
  ON "alcalen_core_f06_state_f06"("tenant_id", "status", "deleted_at");

CREATE TABLE IF NOT EXISTS "alcalen_core_f07_state_f07" (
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
  CONSTRAINT "alcalen_core_f07_state_f07_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "alcalen_core_f07_tenant_idem_idx"
  ON "alcalen_core_f07_state_f07"("tenant_id", "idempotency_key");
CREATE INDEX IF NOT EXISTS "alcalen_core_f07_tenant_status_idx"
  ON "alcalen_core_f07_state_f07"("tenant_id", "status", "deleted_at");

CREATE TABLE IF NOT EXISTS "alcalen_core_f08_state_f08" (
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
  CONSTRAINT "alcalen_core_f08_state_f08_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "alcalen_core_f08_tenant_idem_idx"
  ON "alcalen_core_f08_state_f08"("tenant_id", "idempotency_key");
CREATE INDEX IF NOT EXISTS "alcalen_core_f08_tenant_status_idx"
  ON "alcalen_core_f08_state_f08"("tenant_id", "status", "deleted_at");

CREATE TABLE IF NOT EXISTS "alcalen_auth_f09_state_f09" (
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
  CONSTRAINT "alcalen_auth_f09_state_f09_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "alcalen_auth_f09_tenant_idem_idx"
  ON "alcalen_auth_f09_state_f09"("tenant_id", "idempotency_key");
CREATE INDEX IF NOT EXISTS "alcalen_auth_f09_tenant_status_idx"
  ON "alcalen_auth_f09_state_f09"("tenant_id", "status", "deleted_at");

CREATE TABLE IF NOT EXISTS "alcalen_ai_f10_state_f10" (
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
  CONSTRAINT "alcalen_ai_f10_state_f10_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "alcalen_ai_f10_tenant_idem_idx"
  ON "alcalen_ai_f10_state_f10"("tenant_id", "idempotency_key");
CREATE INDEX IF NOT EXISTS "alcalen_ai_f10_tenant_status_idx"
  ON "alcalen_ai_f10_state_f10"("tenant_id", "status", "deleted_at");
