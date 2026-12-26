import test from 'node:test'
import {updateBankHandoff} from '../../api/pocket/bank-review-storage.ts'

test('bank handoff changes only matching aliases and cannot overwrite concurrent changes',async()=>{
 const {PGlite}=await import(process.env.POCKET_PGLITE)
 const db=new PGlite()
 try{
  await db.exec('CREATE TABLE render_durable_kv(store_key text PRIMARY KEY,value jsonb,updated_at timestamptz)')
  const original={status:'pending',paycrest_order_id:'p'},paid={...original,status:'deposited'}
  const other={status:'settled'}
  for(const change of [{},{i:{...original,paycrest_order_id:'new'}},{p:{...original,status:'refunded'}}]){
   const initial={orders:{i:original,p:original,other,...change},version:3}
   await db.query("INSERT INTO render_durable_kv VALUES ('bank',$1,now()) ON CONFLICT(store_key) DO UPDATE SET value=excluded.value",[JSON.stringify(initial)])
   const result=await db.query(updateBankHandoff,['bank','i','p',JSON.stringify(original),JSON.stringify({i:paid,p:paid})])
   const changed=Object.keys(change).length>0
   assert.equal(result.affectedRows,changed?0:1)
   assert.deepEqual((await db.query('SELECT value FROM render_durable_kv')).rows[0].value,
     changed?initial:{orders:{i:paid,p:paid,other},version:3})
  }
 }finally{await db.close()}
})
import assert from 'node:assert/strict'
import {mergePaycrestOrder} from '../../api/paycrest-order-state.ts'

test('a delayed verified deposit cannot overwrite a refund, failure or settlement',()=>{
 const tx='0x'+'a'.repeat(64)
 const deposit={intent_id:'bank-1',paycrest_order_id:'order-1',source:'bank-withdraw',status:'deposited',tx_hash:tx,gateway_handoff_tx:tx,updated_at:'2026-12-26T11:00:01Z'}
 for(const status of ['settled','refunding','refunded','failed','expired','cancelled']){
  const current={...deposit,status,updated_at:'2026-12-26T11:00:00Z',gateway_handoff_tx:undefined}
  const result=mergePaycrestOrder(current,deposit)
  assert.equal(result.status,status)
  assert.equal(result.funding_tx_hash,undefined)
 }
 assert.throws(()=>mergePaycrestOrder(deposit,{...deposit,funding_tx_hash:'0x'+'b'.repeat(64)}))
 assert.equal(mergePaycrestOrder(deposit,{...deposit,status:'settled',funding_tx_hash:tx}).status,'settled')
})
