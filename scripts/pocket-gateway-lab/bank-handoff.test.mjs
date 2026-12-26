import test from 'node:test'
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
