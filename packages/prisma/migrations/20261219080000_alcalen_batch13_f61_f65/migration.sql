-- Alcalen Batch 13 (R18-F61..R18-F65) exact IF NOT EXISTS migration

CREATE TABLE IF NOT EXISTS "alcalen_travel_timezone_overrides_f61" (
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
  CONSTRAINT "alcalen_travel_timezone_overrides_f61_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "alcalen_travel_timezone_overrides_f61_tenantId_idempotencyKey_key" ON "alcalen_travel_timezone_overrides_f61"("tenantId", "idempotencyKey");
CREATE INDEX IF NOT EXISTS "alcalen_travel_timezone_overrides_f61_tenantId_status_idx" ON "alcalen_travel_timezone_overrides_f61"("tenantId", "status");
CREATE INDEX IF NOT EXISTS "alcalen_travel_timezone_overrides_f61_tenantId_updatedAt_idx" ON "alcalen_travel_timezone_overrides_f61"("tenantId", "updatedAt");

CREATE TABLE IF NOT EXISTS "alcalen_rebac_subteam_hierarchies_f62" (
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
  CONSTRAINT "alcalen_rebac_subteam_hierarchies_f62_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "alcalen_rebac_subteam_hierarchies_f62_tenantId_idempotencyKey_key" ON "alcalen_rebac_subteam_hierarchies_f62"("tenantId", "idempotencyKey");
CREATE INDEX IF NOT EXISTS "alcalen_rebac_subteam_hierarchies_f62_tenantId_status_idx" ON "alcalen_rebac_subteam_hierarchies_f62"("tenantId", "status");
CREATE INDEX IF NOT EXISTS "alcalen_rebac_subteam_hierarchies_f62_tenantId_updatedAt_idx" ON "alcalen_rebac_subteam_hierarchies_f62"("tenantId", "updatedAt");

CREATE TABLE IF NOT EXISTS "alcalen_spam_bot_booking_shields_f63" (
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
  CONSTRAINT "alcalen_spam_bot_booking_shields_f63_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "alcalen_spam_bot_booking_shields_f63_tenantId_idempotencyKey_key" ON "alcalen_spam_bot_booking_shields_f63"("tenantId", "idempotencyKey");
CREATE INDEX IF NOT EXISTS "alcalen_spam_bot_booking_shields_f63_tenantId_status_idx" ON "alcalen_spam_bot_booking_shields_f63"("tenantId", "status");
CREATE INDEX IF NOT EXISTS "alcalen_spam_bot_booking_shields_f63_tenantId_updatedAt_idx" ON "alcalen_spam_bot_booking_shields_f63"("tenantId", "updatedAt");

CREATE TABLE IF NOT EXISTS "alcalen_pre_meeting_ai_dossiers_f64" (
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
  CONSTRAINT "alcalen_pre_meeting_ai_dossiers_f64_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "alcalen_pre_meeting_ai_dossiers_f64_tenantId_idempotencyKey_key" ON "alcalen_pre_meeting_ai_dossiers_f64"("tenantId", "idempotencyKey");
CREATE INDEX IF NOT EXISTS "alcalen_pre_meeting_ai_dossiers_f64_tenantId_status_idx" ON "alcalen_pre_meeting_ai_dossiers_f64"("tenantId", "status");
CREATE INDEX IF NOT EXISTS "alcalen_pre_meeting_ai_dossiers_f64_tenantId_updatedAt_idx" ON "alcalen_pre_meeting_ai_dossiers_f64"("tenantId", "updatedAt");

CREATE TABLE IF NOT EXISTS "alcalen_sms_whatsapp_reminders_f65" (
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
  CONSTRAINT "alcalen_sms_whatsapp_reminders_f65_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "alcalen_sms_whatsapp_reminders_f65_tenantId_idempotencyKey_key" ON "alcalen_sms_whatsapp_reminders_f65"("tenantId", "idempotencyKey");
CREATE INDEX IF NOT EXISTS "alcalen_sms_whatsapp_reminders_f65_tenantId_status_idx" ON "alcalen_sms_whatsapp_reminders_f65"("tenantId", "status");
CREATE INDEX IF NOT EXISTS "alcalen_sms_whatsapp_reminders_f65_tenantId_updatedAt_idx" ON "alcalen_sms_whatsapp_reminders_f65"("tenantId", "updatedAt");
