-- Alcalen Batch 5 (R18-F21..R18-F25) Normalized Tenant-Scoped State Tables
-- Idempotent PostgreSQL migration with composite tenant indexes & optimistic locking

CREATE TABLE IF NOT EXISTS "alcalen_perf_benchmark_runs_f21" (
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
  CONSTRAINT "alcalen_perf_benchmark_runs_f21_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "alcalen_perf_benchmark_runs_f21_tenantId_idempotencyKey_key"
  ON "alcalen_perf_benchmark_runs_f21"("tenantId", "idempotencyKey");
CREATE INDEX IF NOT EXISTS "alcalen_perf_benchmark_runs_f21_tenantId_status_idx"
  ON "alcalen_perf_benchmark_runs_f21"("tenantId", "status");
CREATE INDEX IF NOT EXISTS "alcalen_perf_benchmark_runs_f21_tenantId_updatedAt_idx"
  ON "alcalen_perf_benchmark_runs_f21"("tenantId", "updatedAt");

CREATE TABLE IF NOT EXISTS "alcalen_collab_crdt_snapshots_f22" (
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
  CONSTRAINT "alcalen_collab_crdt_snapshots_f22_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "alcalen_collab_crdt_snapshots_f22_tenantId_idempotencyKey_key"
  ON "alcalen_collab_crdt_snapshots_f22"("tenantId", "idempotencyKey");
CREATE INDEX IF NOT EXISTS "alcalen_collab_crdt_snapshots_f22_tenantId_status_idx"
  ON "alcalen_collab_crdt_snapshots_f22"("tenantId", "status");
CREATE INDEX IF NOT EXISTS "alcalen_collab_crdt_snapshots_f22_tenantId_updatedAt_idx"
  ON "alcalen_collab_crdt_snapshots_f22"("tenantId", "updatedAt");

CREATE TABLE IF NOT EXISTS "alcalen_report_schedules_f23" (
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
  CONSTRAINT "alcalen_report_schedules_f23_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "alcalen_report_schedules_f23_tenantId_idempotencyKey_key"
  ON "alcalen_report_schedules_f23"("tenantId", "idempotencyKey");
CREATE INDEX IF NOT EXISTS "alcalen_report_schedules_f23_tenantId_status_idx"
  ON "alcalen_report_schedules_f23"("tenantId", "status");
CREATE INDEX IF NOT EXISTS "alcalen_report_schedules_f23_tenantId_updatedAt_idx"
  ON "alcalen_report_schedules_f23"("tenantId", "updatedAt");

CREATE TABLE IF NOT EXISTS "alcalen_document_export_jobs_f24" (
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
  CONSTRAINT "alcalen_document_export_jobs_f24_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "alcalen_document_export_jobs_f24_tenantId_idempotencyKey_key"
  ON "alcalen_document_export_jobs_f24"("tenantId", "idempotencyKey");
CREATE INDEX IF NOT EXISTS "alcalen_document_export_jobs_f24_tenantId_status_idx"
  ON "alcalen_document_export_jobs_f24"("tenantId", "status");
CREATE INDEX IF NOT EXISTS "alcalen_document_export_jobs_f24_tenantId_updatedAt_idx"
  ON "alcalen_document_export_jobs_f24"("tenantId", "updatedAt");

CREATE TABLE IF NOT EXISTS "alcalen_experiment_assignments_f25" (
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
  CONSTRAINT "alcalen_experiment_assignments_f25_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "alcalen_experiment_assignments_f25_tenantId_idempotencyKey_key"
  ON "alcalen_experiment_assignments_f25"("tenantId", "idempotencyKey");
CREATE INDEX IF NOT EXISTS "alcalen_experiment_assignments_f25_tenantId_status_idx"
  ON "alcalen_experiment_assignments_f25"("tenantId", "status");
CREATE INDEX IF NOT EXISTS "alcalen_experiment_assignments_f25_tenantId_updatedAt_idx"
  ON "alcalen_experiment_assignments_f25"("tenantId", "updatedAt");
