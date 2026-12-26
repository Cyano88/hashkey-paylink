// Filter inside Postgres. No recipient data or account names are cached.
export const recipientMerchants = `
  SELECT m.item
  FROM render_durable_kv s
  CROSS JOIN LATERAL jsonb_each(s.value->'merchants') WITH ORDINALITY m(k,item,n)
  WHERE s.store_key=$1 AND m.item->>'owner_id'=$2
    AND m.item->>'source'='bank-withdraw' AND m.item->>'encrypted_bank_details' IS NOT NULL
  ORDER BY m.n`

// Preserve alias order for the existing intent deduplication, including replacements.
export const recipientOrders = `
  SELECT o.item->>'merchant_id' AS merchant_id, o.item->>'intent_id' AS intent_id,
         o.item->>'paycrest_order_id' AS paycrest_order_id, o.item->>'tx_hash' AS tx_hash,
         o.item->>'created_at' AS created_at, o.item->>'updated_at' AS updated_at
  FROM render_durable_kv s
  CROSS JOIN LATERAL jsonb_each(s.value->'orders') WITH ORDINALITY o(k,item,n)
  WHERE s.store_key=$1 AND o.item->>'merchant_id'=ANY($2::text[])
  ORDER BY o.n`

export const recipientPreferences = `
  SELECT a.item
  FROM render_durable_kv s
  CROSS JOIN LATERAL jsonb_each(s.value->'actions') WITH ORDINALITY a(k,item,n)
  WHERE s.store_key=$1 AND a.item->>'ownerId'=$2 AND a.item->>'action'='bank-recipient.preference'
  ORDER BY (a.item->>'updatedAt')::numeric DESC NULLS LAST, a.n LIMIT $3`
