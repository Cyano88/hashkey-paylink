import {test} from 'node:test'
import assert from 'node:assert/strict'
import {bankBand,createBankMarketReader} from '../api/pocket/bank-market.ts'
import {createPocketFxQuoteHandler} from '../api/pocket/fx-quote.ts'
const row={network:'base',token:'USDC',fiat:'NGN',balanceCurrency:'NGN',side:'sell',rate:'1500',min:'0.1',max:'30',balance:'219'}
test('uses the lowest funded matching band only',()=>{
 const higher={...row,min:'0.5',balance:'1000'}
 assert.equal(bankBand([higher,row],'NGN','USDC'),'0.1')
 for(const patch of [{network:'solana'},{side:'buy'},{balance:'149'},{balanceCurrency:'USD'},{token:'USDT'},{min:'0'},{max:'0.09'}]){
  assert.equal(bankBand([{...row,...patch},higher],'NGN','USDC'),'0.5')
 }
})
test('one request for all countries, drops stale markets and recovers',async()=>{
 let now=Date.now(),calls=0,age=0
 const countries=['NGN','KES','TZS','UGX']
 const read=createBankMarketReader(async()=>{
  calls++
  return Response.json({status:'success',data:{asOf:new Date(now-age).toISOString(),book:countries.map((fiat,i)=>({...row,fiat,balanceCurrency:fiat,min:String(i+1),balance:'8000'}))}})
 },()=>now)
 assert.deepEqual(await Promise.all(countries.map(c=>read(c,'USDC'))),['1','2','3','4'])
 assert.equal(calls,1)
 now+=31000;age=91000
 assert.equal(await read('NGN','USDC'),undefined)
 now+=5100;age=0
 assert.equal(await read('NGN','USDC'),'1')
})
test('bank minimum prices one dollar independently of request amount, or a verified higher band',async()=>{
 for(const mode of ['live','stale','higher','offline','regular']){
  const calls=[]
  const handler=createPocketFxQuoteHandler({readBand:async()=> mode==='higher'?'2':'0.1',readQuote:async amount=>{
   calls.push(amount)
   if((mode==='higher'||mode==='offline')&&amount==='1')throw Error('Unavailable')
   return {amount,rate:1500,currency:'NGN',stale:mode==='stale',expiresAt:Date.now()+10000}
  }})
  const res={setHeader(){},status(code){assert.equal(code,503);return this},json:x=>x}
  const {quote,ok}=await handler({method:'GET',query:{bankMinimum:mode==='regular'?'0':'1',amount:'0.5'}},res)
  assert.deepEqual(calls,mode==='regular'?['0.5']:mode==='higher'?['1','2']:['1'])
  if(mode==='stale'||mode==='offline'){assert.equal(ok,false);continue}
  assert.equal(quote.bankMinimum,mode==='regular'?undefined:mode==='higher'?'2':'1')
  assert.equal(quote.bankMinimumFiat,mode==='regular'?undefined:mode==='higher'?3000:1000)
 }
})
