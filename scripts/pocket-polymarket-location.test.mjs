import test from 'node:test'
import assert from 'node:assert/strict'
import {randomBytes} from 'node:crypto'
import {createHash} from 'node:crypto'
import worker from './pocket-polymarket-edge.mjs'
import {marketLocation,permitted} from '../api/pocket/polymarket-location.ts'
const secret=randomBytes(32).toString('hex')
async function edge(country,regionCode){
 const path='/api/circle-solana-email',nonce=randomBytes(16).toString('hex'),auth='Bearer fixture'
 const body={action:'inspectMarketSigner',userToken:'fixture',marketOrder:{action:'review'}}
 const payload=JSON.stringify(['pm-location-v2','POST',path,nonce,auth,'',body])
 const digest=createHash('sha256').update(payload).digest('hex')
 const r=new Request('https://example.com/v1/location',{method:'POST',body:digest,headers:{'content-length':'64','x-pocket-pm-country':'NG'}})
 Object.defineProperty(r,'cf',{value:{country,regionCode}})
 const signed=await worker.fetch(r,{POCKET_PM_EDGE_SECRET:secret})
 const headers=new Headers({authorization:auth,'x-pocket-pm-nonce':nonce})
 if(signed.ok)for(const [k,v] of Object.entries(await signed.json()))headers.set('x-pocket-pm-'+(k==='stamp'?'time':k),v)
 return {method:'POST',originalUrl:path,headers,body,get:k=>headers.get(k)}
}
test('network policy handles blocked and close-only regions separately',async()=>{
 for(const region of ['IR','CU','KP','SY','UA-09','UA-14','UA-43']){
  const decision=marketLocation(await edge(...region.split('-')),secret)
  assert.equal(decision,'blocked',region)
  assert.equal(permitted(decision,'SELL'),false)
  assert.equal(permitted(decision,'BUY'),false)
 }
 for(const region of ['US','DE','AU','CA-BC','CA-ON','CA-QC','CA-AB','GB','BR','IE','JP','KR','NL']){
  const decision=marketLocation(await edge(...region.split('-')),secret)
  assert.equal(decision,'closeOnly',region)
  assert.equal(permitted(decision,'BUY'),false)
  assert.equal(permitted(decision,'SELL'),true)
 }
 for(const region of ['NG','KE','TZ','UG','CA-NS','UA-30'])assert.equal(marketLocation(await edge(...region.split('-')),secret),'pass',region)
})
test('missing and substituted metadata, expired proofs and alternate origins fail closed',async()=>{
 for(const country of ['XX','T1','ZZ','UA','CA',undefined]){
  assert.equal(marketLocation(await edge(country),secret),'unknown')
 }
 const r=await edge('US')
 assert.equal(marketLocation(r,secret,Date.now()+31000),'unknown')
 r.headers.set('x-pocket-pm-country','NG')
 assert.equal(marketLocation(r,secret),'unknown')
 const changed=await edge('NG')
 changed.headers.set('authorization','Bearer second')
 assert.equal(marketLocation(changed,secret),'unknown')
 const order=await edge('NG')
 order.body.marketOrder.action='submit'
 assert.equal(marketLocation(order,secret),'unknown')
 const approval=await edge('NG')
 approval.headers.set('x-pocket-payment-approval','changed')
 assert.equal(marketLocation(approval,secret),'unknown')
 const nonce=await edge('NG')
 nonce.headers.set('x-pocket-pm-nonce','a'.repeat(32))
 assert.equal(marketLocation(nonce,secret),'unknown')
 const alternate=await edge('NG')
 alternate.originalUrl='/other'
 assert.equal(marketLocation(alternate,secret),'unknown')
})
