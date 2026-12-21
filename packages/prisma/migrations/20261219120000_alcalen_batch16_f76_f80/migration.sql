-- Alcalen Batch 16 (R18-F76..R18-F80) tenant-isolated state tables

CREATE TABLE IF NOT EXISTS "alcalen_mobile_pwa_host_f76" (
  "id" TEXT NOT NULL,
  "tenant_id" TEXT NOT NULL,
  "idempotency_key" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'ACTIVE',
  "payload_json" TEXT NOT NULL,
  "version" INTEGER NOT NULL DEFAULT 1,
  "deleted_at" TIMESTAMP(3),
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "alcalen_mobile_pwa_host_f76_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "alcalen_f76_tenant_idempotency_uq" ON "alcalen_mobile_pwa_host_f76" ("tenant_id", "idempotency_key");
CREATE INDEX IF NOT EXISTS "alcalen_f76_tenant_status_idx" ON "alcalen_mobile_pwa_host_f76" ("tenant_id", "status", "deleted_at");

CREATE TABLE IF NOT EXISTS "alcalen_outcome_capture_f77" (
  "id" TEXT NOT NULL,
  "tenant_id" TEXT NOT NULL,
  "idempotency_key" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'ACTIVE',
  "payload_json" TEXT NOT NULL,
  "version" INTEGER NOT NULL DEFAULT 1,
  "deleted_at" TIMESTAMP(3),
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "alcalen_outcome_capture_f77_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "alcalen_f77_tenant_idempotency_uq" ON "alcalen_outcome_capture_f77" ("tenant_id", "idempotency_key");
CREATE INDEX IF NOT EXISTS "alcalen_f77_tenant_status_idx" ON "alcalen_outcome_capture_f77" ("tenant_id", "status", "deleted_at");

CREATE TABLE IF NOT EXISTS "alcalen_migrator_f78" (
  "id" TEXT NOT NULL,
  "tenant_id" TEXT NOT NULL,
  "idempotency_key" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'ACTIVE',
  "payload_json" TEXT NOT NULL,
  "version" INTEGER NOT NULL DEFAULT 1,
  "deleted_at" TIMESTAMP(3),
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "alcalen_migrator_f78_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "alcalen_f78_tenant_idempotency_uq" ON "alcalen_migrator_f78" ("tenant_id", "idempotency_key");
CREATE INDEX IF NOT EXISTS "alcalen_f78_tenant_status_idx" ON "alcalen_migrator_f78" ("tenant_id", "status", "deleted_at");

CREATE TABLE IF NOT EXISTS "alcalen_ai_model_research_f79" (
  "id" TEXT NOT NULL,
  "tenant_id" TEXT NOT NULL,
  "idempotency_key" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'ACTIVE',
  "payload_json" TEXT NOT NULL,
  "version" INTEGER NOT NULL DEFAULT 1,
  "deleted_at" TIMESTAMP(3),
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "alcalen_ai_model_research_f79_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "alcalen_f79_tenant_idempotency_uq" ON "alcalen_ai_model_research_f79" ("tenant_id", "idempotency_key");
CREATE INDEX IF NOT EXISTS "alcalen_f79_tenant_status_idx" ON "alcalen_ai_model_research_f79" ("tenant_id", "status", "deleted_at");

CREATE TABLE IF NOT EXISTS "alcalen_autonomous_nl_f80" (
  "id" TEXT NOT NULL,
  "tenant_id" TEXT NOT NULL,
  "idempotency_key" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'ACTIVE',
  "payload_json" TEXT NOT NULL,
  "version" INTEGER NOT NULL DEFAULT 1,
  "deleted_at" TIMESTAMP(3),
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "alcalen_autonomous_nl_f80_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "alcalen_f80_tenant_idempotency_uq" ON "alcalen_autonomous_nl_f80" ("tenant_id", "idempotency_key");
CREATE INDEX IF NOT EXISTS "alcalen_f80_tenant_status_idx" ON "alcalen_autonomous_nl_f80" ("tenant_id", "status", "deleted_at");
