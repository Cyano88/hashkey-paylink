import test from 'node:test'
import assert from 'node:assert/strict'
import {createCrossBridgeHandler} from '../api/pocket/cross-bridge-api.ts'
import {createPocketBridgeHandler} from '../api/pocket/bridge.ts'
import {assertNoRelayTool,blockRelayWrite} from '../api/pocket/bridge-provider-policy.ts'
import {fetchCrossBridgeRelayReview} from '../api/pocket/cross-bridge-provider.ts'
import {createSolanaUsdtBridgeHandler} from '../api/pocket/solana-usdt-bridge-api.ts'
const identity=async()=>({userId:'test'})
async function post(handler,body){
 const res={code:200,setHeader(){},status(n){this.code=n;return this},json(data){this.data=data}}
 await handler({method:'POST',body},res)
 return res
}
test('Relay pauses cover stale approvals and fresh requests',async()=>{
 const handler=createCrossBridgeHandler({identity,durable:()=>true,enabled:()=>true,open:async()=>({quote:{id:'old',input:{}},route:{provider:'relay'}})})
 const pair={source:'solana',destination:'arc',from:'USDC',to:'USDC',amount:'2'}
 for(const action of ['prepare','submit','signed','preview','quote']){
  const {code,data}=await post(handler,{...pair,action,quoteToken:'old'})
  assert.equal(code,503,JSON.stringify(data))
  assert.equal(data.code,'route_unavailable')
 }
 let calls=0
 await assert.rejects(fetchCrossBridgeRelayReview({...pair,amountUnits:'2000000'},'',async()=>{calls++},null))
 assert.equal(calls,0)
})
test('Solana USDT allows recovery of old operations only',async()=>{
 const handler=createSolanaUsdtBridgeHandler({verifyUser:identity,state:()=>({read:async()=>({phase:'cancelled'})})})
 for(const action of ['quote','prepare','submit','signed'])assert.equal((await post(handler,{action})).code,503)
 assert.equal((await post(handler,{action:'status',quoteToken:'solana:old'})).data.status,'cancelled')
 assert.equal(blockRelayWrite(['status']),true)
 for(const action of ['status','cancel'])assert.equal(blockRelayWrite(action),false)
})
test('LI.FI nested Relay steps are blocked',()=>{
 assertNoRelayTool({tool:'across',includedSteps:[{tool:'across'}]})
 for(const bad of [{tool:'Relay'},{toolDetails:{key:'relayProtocol'}}])
  assert.throws(()=>assertNoRelayTool({tool:'squid',includedSteps:[{includedSteps:[bad]}]}),{code:'route_unavailable'})
})
test('all six USDC directions dispatch to Circle quote handlers',async()=>{
 const handler=createPocketBridgeHandler({verifyUser:identity,readLink:async()=>({circleWalletAddress:'test',circleWalletId:'test'}),
 solanaQuote:async(_,r)=>({...r,networkFeeUnits:'1000',providerFeeUnits:'2000',quoteToken:'sol'}),
 evmQuote:async r=>({source:r.chain,destination:r.destination,quoteToken:'evm'})})
 for(const source of ['base','arc','solana'])for(const destination of ['base','arc','solana']){
  if(source===destination)continue
  const {code,data}=await post(handler,{action:'quote',source,destination,amount:'2',asset:'USDC'})
  assert.equal(code,200,JSON.stringify(data))
  assert.equal(data.quote.source,source)
  assert.equal(data.quote.destination,destination)
  assert.equal(data.quote.quoteToken,source==='solana'?'sol':'evm')
 }
})

test('saved Solana signatures reconcile without broadcasting',async()=>{
 const {createSolanaUsdtBridgeState}=await import('../api/pocket/solana-usdt-bridge-state.ts')
 for(const [status,phase] of [[null,'signed'],[{confirmationStatus:'finalized',err:null},'source_confirmed'],[{confirmationStatus:'finalized',err:{}},'source_failed']]){
  const row={id:'saved',ownerId:'test',signedTransaction:'fixture',signature:'signature',phase:'signed'}
  const state=createSolanaUsdtBridgeState({read:async()=>row,update:async(_,fn)=>fn(row)})
  const result=await state.submit('test','saved',{getSignatureStatuses:async()=>({value:[status]}),getBlockHeight:async()=>1,sendRawTransaction:async()=>assert.fail('rebroadcast')})
  assert.equal(result.phase,phase)
 }
})
