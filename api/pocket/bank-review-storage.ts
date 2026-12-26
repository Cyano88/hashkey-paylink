// Bank draft and handoff fast paths. PostgreSQL rechecks the predicate
// after a concurrent writer commits. A miss leaves the existing merge rules in charge.
export const appendAudit = `
  UPDATE render_durable_kv
  SET value = jsonb_set(value, ARRAY['actions',$2::text], $3::jsonb), updated_at=now()
  WHERE store_key=$1 AND jsonb_typeof(value->'actions')='object'
    AND NOT (value->'actions' ? $2)
    AND NOT EXISTS (SELECT 1 FROM jsonb_each(value->'actions') a WHERE a.value @> $4::jsonb)`

export const insertOrder = `
  UPDATE render_durable_kv
  SET value=jsonb_set(value,'{orders}',(value->'orders') || $2::jsonb), updated_at=now()
  WHERE store_key=$1 AND jsonb_typeof(value->'orders')='object'
    AND NOT (value->'orders' ?| $3::text[])`

// Both keys must still describe the exact order that was verified.
export const updateBankHandoff = `
  UPDATE render_durable_kv
  SET value=jsonb_set(value,'{orders}',(value->'orders') || $5::jsonb), updated_at=now()
  WHERE store_key=$1 AND value->'orders'->($2::text)=$4::jsonb
    AND value->'orders'->($3::text)=$4::jsonb`

export const insertExecution = `
  UPDATE render_durable_kv
  SET value=value || jsonb_build_object(
    'intents',(value->'intents') || $2::jsonb,
    'idempotency',(value->'idempotency') || $3::jsonb,
    'ledgerOutbox',coalesce(value->'ledgerOutbox','{}'::jsonb) || $4::jsonb
  ), updated_at=now()
  WHERE store_key=$1 AND jsonb_typeof(value->'intents')='object'
    AND jsonb_typeof(value->'idempotency')='object'
    AND coalesce(jsonb_typeof(value->'ledgerOutbox'),'object')='object'
    AND NOT (value->'intents' ? $5) AND NOT (value->'idempotency' ? $6)`

export const removePublished = `
  UPDATE render_durable_kv SET value=jsonb_set(value,'{ledgerOutbox}',(value->'ledgerOutbox') - $2::text[]), updated_at=now()
  WHERE store_key=$1 AND value->'ledgerOutbox' @> $3::jsonb`

export const insertDraft = `
  UPDATE render_durable_kv
  SET value=value || jsonb_build_object(
    'merchants',(value->'merchants') || $2::jsonb,
    'intents',(value->'intents') || $3::jsonb
  ), updated_at=now()
  WHERE store_key=$1 AND jsonb_typeof(value->'merchants')='object' AND jsonb_typeof(value->'intents')='object'
    AND NOT (value->'merchants' ? $4) AND NOT (value->'intents' ? $5)`

// Bank preparation has no transfer to reconcile. Persist its audit atomically
// with the draft, independently of the shared wallet execution journal.
export const insertAuditedDraft = `
  WITH created AS (${insertDraft} RETURNING store_key)
  INSERT INTO render_durable_kv (store_key,value,updated_at)
  SELECT $6::text,$7::jsonb,now() FROM created`
