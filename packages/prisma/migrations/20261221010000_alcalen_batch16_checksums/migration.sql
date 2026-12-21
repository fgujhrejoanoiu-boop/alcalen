BEGIN;

-- Retain the existing named unique indexes. Prisma exposes their standard
-- tenantId_idempotencyKey selector once only the physical map is specified.
DO $migration$
DECLARE
  target record;
BEGIN
  FOR target IN
    SELECT * FROM (VALUES
      ('alcalen_mobile_pwa_host_f76', 'R18-F76'),
      ('alcalen_outcome_capture_f77', 'R18-F77'),
      ('alcalen_migrator_f78', 'R18-F78'),
      ('alcalen_ai_model_research_f79', 'R18-F79'),
      ('alcalen_autonomous_nl_f80', 'R18-F80')
    ) AS features(table_name, feature_id)
  LOOP
    EXECUTE format('ALTER TABLE %I ADD COLUMN IF NOT EXISTS audit_checksum TEXT', target.table_name);
    -- Match the field order and whitespace of the writer's JSON.stringify.
    -- Quote scalar strings individually to preserve the original payload bytes.
    EXECUTE format($backfill$
      UPDATE %I
      SET audit_checksum = encode(sha256(convert_to(
        '{"featureId":' || to_json($1::text)::text ||
        ',"tenantId":' || to_json(tenant_id)::text ||
        ',"idempotencyKey":' || to_json(idempotency_key)::text ||
        ',"status":' || to_json(status)::text ||
        ',"version":' || version::text ||
        ',"payloadJson":' || to_json(payload_json)::text || '}',
        'UTF8')), 'hex')
      WHERE audit_checksum IS NULL
    $backfill$, target.table_name) USING target.feature_id;
    EXECUTE format('ALTER TABLE %I ALTER COLUMN audit_checksum SET NOT NULL', target.table_name);
  END LOOP;
END
$migration$;

COMMIT;
