import {queryDurablePostgres} from '../render-durable-store.js'

// Scrub only expired, unverified bank evidence. Preserve KYC decisions,
// verified records and the rest of each job. Never return identity fields.
export const purgeSql=`WITH batch AS (
 SELECT store_key,value FROM render_durable_kv
 WHERE store_key LIKE 'hashpaylink:pocket-kyc:v3:production:%'
 AND jsonb_typeof(value->'jobs')='array'
 AND (jsonb_path_exists(value,'$.jobs[*].bankProof ? (@.stage == "pending" && @.expires <= $now)',jsonb_build_object('now',$1::bigint))
 OR jsonb_path_exists(value,'$.jobs[*].bankAttempt.check ? (@.stage == "pending" && @.expires <= $now)',jsonb_build_object('now',$1::bigint)))
 ORDER BY store_key LIMIT 100 FOR UPDATE SKIP LOCKED
), scrubbed AS (
 SELECT store_key,jsonb_agg(
 CASE WHEN item#>>'{bankProof,stage}'='pending' AND (item#>>'{bankProof,expires}')::bigint <= $1
 THEN item-'bankProof' ELSE item END ORDER BY ord) AS jobs
 FROM batch CROSS JOIN LATERAL jsonb_array_elements(value->'jobs') WITH ORDINALITY AS j(job,ord)
 CROSS JOIN LATERAL (SELECT CASE WHEN job#>>'{bankAttempt,check,stage}'='pending'
 AND (job#>>'{bankAttempt,check,expires}')::bigint <= $1 THEN job#-'{bankAttempt,check}' ELSE job END AS item) cleaned
 GROUP BY store_key
)
UPDATE render_durable_kv kv SET value=jsonb_set(kv.value,'{jobs}',s.jobs),updated_at=now()
FROM scrubbed s WHERE kv.store_key=s.store_key`

let nextRun=0,running=false
export async function purgeExpiredDepositProofs(){
 if(running||Date.now()<nextRun||(!process.env.POCKET_NAIRA_ID_KEY&&process.env.POCKET_NAIRA_FUNDING!=='true'))return
 running=true
 nextRun=Date.now()+300000
 try{
  const result=await queryDurablePostgres(purgeSql,[Date.now()])
  if(result.rowCount===100)nextRun=0
 }finally{running=false}
}
