import test from 'node:test'
import assert from 'node:assert/strict'
import {recoverCashSource} from '../../api/pocket/cash-source-recovery.ts'
for(const action of ['wallet.native-swap','wallet.cash-conversion'])test('offline source discovery '+action,async()=>{
 const q={walletId:'one',walletAddress:'0x'+'1'.repeat(40)}
 const r={status:'submitted',action,idempotencyKey:'unit',metadata:{network:'base',walletAddress:q.walletAddress},updatedAt:Date.now()-60000}
 const tx={walletId:'one',sourceAddress:q.walletAddress,operation:'CONTRACT_EXECUTION',blockchain:'BASE',refId:'unit',txHash:'0x'+'a'.repeat(64)}
 let saves=0
 const save=async value=>{saves++;return value}
 for(const rows of [[],[tx,tx],[{...tx,refId:'other'}],[{...tx,walletId:'other'}],[{...tx,blockchain:'ARC'}],[{...tx,txHash:null}]]){
  assert.equal(await recoverCashSource(r,q,save,async()=>rows),r)
 }
 assert.equal(saves,0)
 const saved=await recoverCashSource(r,q,save,async()=>[tx])
 assert.equal(saved.metadata.txHash,tx.txHash)
 assert.equal(saved.status,'submitted')
 assert.equal(await recoverCashSource(saved,q,save,async()=>assert.fail()),saved)
 assert.equal(saves,1)
})
