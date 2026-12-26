import assert from 'node:assert/strict'
import test from 'node:test'
import {createPocketFxQuoteReader,readBankQuote} from '../../api/pocket/fx-quote.ts'
import {createBankMarketReader} from '../../api/pocket/bank-market.ts'

const quote=rate=>({status:'success',data:{sell:{rate}}})
for (const stage of ['headers','body']) test('Stalled '+stage+' release the shared rate request without late cache writes',{timeout:9000},async()=>{
 let calls=0,release,signal
 const stalled=new Promise(resolve=>{release=resolve})
 const saved=[]
 const reader=createPocketFxQuoteReader({
  readLastKnown:async()=>undefined,writeLastKnown:async q=>{saved.push(q.rate)},
  fetcher:async(_,opts)=>{
   if(++calls>1)return Response.json(quote(1500))
   signal=opts.signal
   return stage==='headers'?stalled:{ok:true,json:()=>stalled}
  }
 })
 const read=()=>readBankQuote('NGN','USDC',reader,()=>assert.fail('unexpected market retry'))
 await Promise.all([read(),read()].map(p=>assert.rejects(p,{code:'BANK_RATE_TIMEOUT'})))
 assert.equal(calls,1)
 assert.equal(signal.aborted,true)
 assert.equal((await read()).bankMinimumFiat,1000)
 release(stage==='headers'?Response.json(quote(1900)):quote(1900))
 await new Promise(resolve=>setImmediate(resolve))
 assert.deepEqual(saved,[1500])
 assert.equal((await read()).rate,1500)
 assert.equal(calls,2)
})
test('A stalled market book cannot block later lookups',{timeout:7000},async()=>{
 let calls=0,now=Date.now()
 const reader=createBankMarketReader(async()=>++calls===1?new Promise(()=>{}):Response.json({
  status:'success',data:{asOf:new Date(now).toISOString(),book:[{network:'base',token:'USDC',fiat:'KES',side:'sell',balanceCurrency:'KES',min:'2',rate:'130',max:'50',balance:'5000'}]}
 }),()=>now)
 assert.equal(await reader('KES','USDC'),undefined)
 now+=6000
 assert.equal(await reader('KES','USDC'),'2')
})
