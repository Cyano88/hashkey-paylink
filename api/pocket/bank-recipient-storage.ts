// Filter inside Postgres. No recipient data or account names are cached.
export const recipientMerchants = `
  SELECT m.item
  FROM render_durable_kv s
  CROSS JOIN LATERAL jsonb_path_query(s.value->'merchants',
    'lax $.* ? (@.owner_id == $owner && @.source == "bank-withdraw")',
    jsonb_build_object('owner',$2::text)) WITH ORDINALITY m(item,n)
  WHERE s.store_key=$1 AND m.item->>'owner_id'=$2
    AND m.item->>'source'='bank-withdraw' AND m.item->>'encrypted_bank_details' IS NOT NULL
  ORDER BY m.n`

// Preserve alias order for the existing intent deduplication, including replacements.
// JSON path comparisons grow with the ID list. Retain the array membership
// query for large directories. Both branches keep the exact SQL filter.
export function recipientOrderQuery(count: number) {
  const rows = count <= 32
    ? `jsonb_path_query(s.value->'orders', 'lax $.* ? (@.merchant_id == $ids[*])',
        jsonb_build_object('ids',$2::text[])) WITH ORDINALITY o(item,n)`
    : `jsonb_each(s.value->'orders') WITH ORDINALITY o(k,item,n)`
  return `
  SELECT o.item->>'merchant_id' AS merchant_id, o.item->>'intent_id' AS intent_id,
         o.item->>'paycrest_order_id' AS paycrest_order_id, o.item->>'tx_hash' AS tx_hash,
         o.item->>'created_at' AS created_at, o.item->>'updated_at' AS updated_at
  FROM render_durable_kv s
  CROSS JOIN LATERAL ${rows}
  WHERE s.store_key=$1 AND o.item->>'merchant_id'=ANY($2::text[])
  ORDER BY o.n`
}

export const recipientPreferences = `
  SELECT a.item
  FROM render_durable_kv s
  CROSS JOIN LATERAL jsonb_path_query(s.value->'actions',
    'lax $.* ? (@.ownerId == $owner && @.action == "bank-recipient.preference")',
    jsonb_build_object('owner',$2::text)) WITH ORDINALITY a(item,n)
  WHERE s.store_key=$1 AND a.item->>'ownerId'=$2 AND a.item->>'action'='bank-recipient.preference'
  ORDER BY (a.item->>'updatedAt')::numeric DESC NULLS LAST, a.n LIMIT $3`
