import assert from 'node:assert/strict'
import test from 'node:test'
import {deliverStockNotices,normalizeStockNotices} from '../api/pocket/xstocks-notifications-store.ts'
test('reopening Pocket does not replay historical trades or suppress recent sales',async()=>{
 const store=normalizeStockNotices(),sent=[]
 for(const [suffix,age] of [['recent',5000],['old',601000],['days',3*86400000],['future',-60000],['bad',NaN]]){
  const id='owner:trade:'+suffix
  store.notices[id]={id,owner:'owner',at:Date.now()-age,title:'Stock sold',body:'fixture',trade:suffix==='days'?undefined:{action:'sell'}}
 }
 const deps={configured:()=>true,listOwners:async()=>['owner'],read:async()=>store,mutate:async fn=>fn(store),send:async(_,event)=>{sent.push(event);return true}}
 await deliverStockNotices(deps)
 await deliverStockNotices(deps)
 assert.deepEqual(sent,['xstocks:owner:trade:recent'])
 assert.equal(Object.keys(store.notices).length,5)
})