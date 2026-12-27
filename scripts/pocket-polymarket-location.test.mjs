import test from 'node:test'
import assert from 'node:assert/strict'
import {randomBytes} from 'node:crypto'
import {marketRequest} from './pocket-polymarket-edge.mjs'
import {marketLocation,permitted} from '../api/pocket/polymarket-location.ts'
const secret=randomBytes(32).toString('hex')
async function edge(country,regionCode,origin='https://pocket.hashpaylink.com'){
 const path='/api/circle-solana-email'
 const r=new Request(origin+path,{method:'POST',body:'preserved',headers:{authorization:'Bearer fixture','x-pocket-pm-country':'NG','x-pocket-pm-proof':'f'.repeat(64),'x-pocket-pm-region':'AB'}})
 Object.defineProperty(r,'cf',{value:{country,regionCode}})
 const signed=await marketRequest(r,{POCKET_PM_EDGE_SECRET:secret})
 assert.equal(await signed.text(),'preserved')
 return {method:'POST',originalUrl:path,get:k=>signed.headers.get(k),headers:signed.headers}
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
 assert.equal(marketLocation(await edge('NG','','https://example.com'),secret),'unknown')
})
