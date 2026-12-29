import test from 'node:test'
import assert from 'node:assert/strict'
import {purgeSql} from '../../api/pocket/naira-retention.ts'
test('expiry scrubs only pending NINs, including enrolled-user retries',async t=>{
 const {PGlite}=await import(process.env.POCKET_PGLITE)
 const db=new PGlite()
 t.after(()=>db.close())
 await db.query('CREATE TABLE render_durable_kv(store_key text PRIMARY KEY,value jsonb,updated_at timestamptz)')
 const expired={stage:'pending',expires:10,box:'fixture'},fresh={...expired,expires:11},verified={...expired,stage:'verified',expires:0}
 const row={id:'keep',jobs:[{id:1,bankProof:expired},{id:2,bankProof:fresh},{id:3,bankProof:verified,bankAttempt:{id:4,check:expired}}]}
 for(const key of ['hashpaylink:pocket-kyc:v3:production:sample','unrelated'])await db.query('INSERT INTO render_durable_kv VALUES($1,$2,now())',[key,row])
 await db.query(purgeSql,[10])
 const {rows}=await db.query('SELECT value FROM render_durable_kv ORDER BY store_key')
 assert.deepEqual(rows[0].value,{id:'keep',jobs:[{id:1},{id:2,bankProof:fresh},{id:3,bankProof:verified,bankAttempt:{id:4}}]})
 assert.deepEqual(rows[1].value,row)
 assert.equal((await db.query(purgeSql,[10])).affectedRows,0)
})
