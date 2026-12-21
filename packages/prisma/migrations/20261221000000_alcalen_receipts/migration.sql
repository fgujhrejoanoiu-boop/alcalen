BEGIN;

-- The unique insert serializes same-key retries until both state and usage commit.
CREATE TABLE IF NOT EXISTS "alcalen_create_receipts" (
  "tenant_id" TEXT NOT NULL,
  "feature_key" TEXT NOT NULL,
  "idempotency_key" TEXT NOT NULL,
  "request_hash" TEXT NOT NULL,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY ("tenant_id", "feature_key", "idempotency_key")
);

CREATE OR REPLACE FUNCTION alcalen_reject_usage_mutation() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Alcalen usage is append-only' USING ERRCODE = '55000';
END;
$$;

CREATE OR REPLACE TRIGGER alcalen_append_only
BEFORE UPDATE OR DELETE OR TRUNCATE ON "alcalen_usage_ledger"
FOR EACH STATEMENT EXECUTE FUNCTION alcalen_reject_usage_mutation();

COMMIT;
