import assert from 'node:assert/strict'
import test from 'node:test'
import {multiJournal} from '../../api/pocket/gateway-multi-journal.mjs'
import {expiredBeforeDispatch} from '../../api/pocket/gateway-dispatch.mjs'

test('release only provably unsent cash, never replay an ambiguous dispatch',async()=>{
 const {PGlite}=await import(process.env.POCKET_PGLITE||'@electric-sql/pglite')
 const db=new PGlite()
 try{
  const journal=multiJournal((q,a)=>db.query(q,a))
  const payment='cash-send:fixture'
  const owner='fixture'
  const input={owner,payment,sources:[{domain:6,depositor:'fixture'}],review:async()=>({proofs:[{}],total:'1000000',expiresAt:Date.now()+60000})}
  await assert.rejects(journal.start({...input,submit:async()=>expiredBeforeDispatch}),{unsubmittedPayment:payment})
  assert.equal(await journal.activeSend(owner),undefined)
  assert.equal(await journal.lookup(owner,payment),null)
  let calls=0
  const submit=async()=>{calls++;throw Error('response lost')}
  assert.equal((await journal.start({...input,submit})).state,'checking')
  assert.equal(await journal.activeSend(owner),payment)
  assert.equal((await journal.start({...input,submit})).state,'checking')
  assert.equal(calls,1)
 }finally{await db.close()}
})
