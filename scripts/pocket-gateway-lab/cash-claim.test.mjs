import test from 'node:test'
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import pg from 'pg'

test('cash completion requires an unexpired, consumed source approval and succeeds only once',async t=>{
 const {PGlite}=await import(process.env.POCKET_PGLITE||'@electric-sql/pglite')
 const db=new PGlite()
 const prior=process.env.DATABASE_URL
 process.env.DATABASE_URL='postgres://localhost:1/isolated'
 t.after(async()=>{if(prior===undefined)delete process.env.DATABASE_URL;else process.env.DATABASE_URL=prior;await db.close()})
 // Single connection harness. Exercise the durable transaction SQL in order.
 let tail=Promise.resolve()
 t.mock.method(pg.Pool.prototype,'query',(sql,args)=>db.query(sql,args))
 t.mock.method(pg.Pool.prototype,'connect',async()=>{
  const prev=tail
  let release
  tail=new Promise(resolve=>{release=resolve})
  await prev
  return {query:(sql,args)=>db.query(sql,args),release}
 })
 const {consumeCashCompletion:claim,consumePocketPaymentApproval:consume}=await import('../../api/pocket/payment-security.ts')
 const {writeDurableJson}=await import('../../api/render-durable-store.ts')
 const token='A'.repeat(42)
 const key='pocket-approval:v1:'+createHash('sha256').update(token).digest('hex')
 const seed=expiresAt=>writeDurableJson(key,{version:1,ownerId:'owner',uses:0,expiresAt})
 assert.equal(await claim(token,'owner'),false)
 await seed(Date.now()-1)
 assert.equal(await consume(token,'owner',Date.now()-5000),true)
 assert.equal(await claim(token,'owner'),false)
 await seed(Date.now()+120000)
 assert.equal(await claim(token,'owner'),false)
 assert.equal(await consume(token,'owner'),true)
 assert.equal(await claim(token,'other'),false)
 const results=await Promise.all(Array.from({length:6},()=>claim(token,'owner')))
 assert.equal(results.filter(Boolean).length,1)
 assert.equal(await consume(token,'owner'),false)
 assert.equal(await claim(token,'owner'),false)
})
