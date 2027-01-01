import test from 'node:test'
import assert from 'node:assert/strict'
import {Wallet,TypedDataEncoder,concat,toUtf8Bytes,toBeHex} from 'ethers'
import {checkDepth,validCheck} from '../api/pocket/polymarket-order-check.ts'
import {orderEnvelope,signedOrder} from '../api/pocket/polymarket-order-signature.ts'

const wallet=Wallet.createRandom(),deposit=Wallet.createRandom().address
const now=1798366200000
const ticker='PMBTC5M-1798366200'
const token='564415250427739871976042934844437190177183087045301963373962590526336139264'
const condition='0x'+'3'.repeat(64)
const meta={v:'v2',c:condition,ao:true,mos:5,mts:0.01,t:[{o:'Down',t:'12'},{o:'Up',t:token}],fd:{e:1,to:true,r:0.05}}
const book={version:'v2',timestamp:String(now),min_order_size:'5',tick_size:'0.01',asset_id:token,market:condition,neg_risk:false,
 asks:[{price:'0.52',size:'50'}],bids:[{price:'0.51',size:'50'}]}
async function review(side,changes={},at=now,levels={}){
 const input={ticker,side,outcome:'Up',...(side==='BUY'?{spend:'10000000'}:{shares:'10000000'}),...changes}
 const depth=await checkDepth(input,async u=>Response.json(u.includes('/book?')?{...book,...levels,timestamp:String(at)}:meta),async()=>({asset:token,other:'12',condition,minimum:5,closesAt:now/1000+300}),()=>at)
 return {state:'review',reason:'checked',depth}
}
for(const side of ['BUY','SELL'])test(side+' round trip through JSON typed data and independently encoded deposit signature',async()=>{
 const r=await review(side)
 const env=orderEnvelope(r,wallet.address,deposit,now)
 const {domain,types:{Order,TypedDataSign},message}=JSON.parse(JSON.stringify(env.circleData))
 assert.equal(domain.verifyingContract.toLowerCase(),'0xe3333700ca9d93003f00f0f71f8515005f6c00aa')
 assert.equal(domain.version,'3')
 assert.equal(domain.chainId,137)
 assert.equal(message.contents.maker,deposit)
 assert.equal(message.contents.signer,deposit)
 assert.equal(message.contents.tokenId,token)
 assert.equal(message.contents.side,side==='BUY'?0:1)
 assert.equal(message.contents.makerAmount,'10000000')
 assert.equal(message.contents.takerAmount,side==='BUY'?'19230700':'5100000')
 assert.equal(message.contents.signatureType,3)
 const typed={Order,TypedDataSign}
 assert.equal(TypedDataEncoder.hash(domain,typed,message),env.digest)
 const sig=await wallet.signTypedData(domain,typed,message)
 const result=await signedOrder(env,sig,r,wallet.address,deposit,now+250)
 if(side==='SELL'){
  const finer={...r,depth:{...r.depth,bookStep:'1000',metaStep:'1000'}}
  assert.deepEqual(await signedOrder(env,sig,finer,wallet.address,deposit,now+250),result)
  await assert.rejects(signedOrder(env,sig,{...finer,depth:{...finer.depth,limit:'509000',takerAmount:'5090000'}},wallet.address,deposit,now+250))
 }
 assert.equal(result.orderType,'FOK')
 assert.equal(result.order.side,side)
 const orderType=TypedDataEncoder.from({Order}).encodeType('Order')
 assert.equal(orderType,'Order(uint256 salt,address maker,address signer,uint256 tokenId,uint256 makerAmount,uint256 takerAmount,uint8 side,uint8 signatureType,uint256 timestamp,bytes32 metadata,bytes32 builder)')
 assert.equal(result.order.signature,concat([sig,TypedDataEncoder.hashDomain(domain),TypedDataEncoder.hashStruct('Order',{Order},message.contents),toUtf8Bytes(orderType),toBeHex(orderType.length,2)]))
 assert.equal(TypedDataEncoder.hash(domain,{Order},message.contents),env.orderHash)
 assert.doesNotThrow(()=>JSON.stringify(result))
 await assert.rejects(signedOrder(env,sig,r,wallet.address,deposit,env.expires))
 await assert.rejects(signedOrder(env,await Wallet.createRandom().signTypedData(domain,typed,message),r,wallet.address,deposit,now))
 env.typed.message.contents.takerAmount+=1n
 await assert.rejects(signedOrder(env,sig,r,wallet.address,deposit,now))
})
test('reject wrong input units, insufficient depth, stale reviews and unsupported permissions',async()=>{
 const r=await review('BUY')
 for(const reason of ['closeOnly','reserved','approval','insufficient'])assert.throws(()=>orderEnvelope({...r,reason},wallet.address,deposit,now))
 assert.throws(()=>orderEnvelope(r,wallet.address,wallet.address,now))
 assert.throws(()=>orderEnvelope(r,wallet.address,deposit,now+5000))
 assert.throws(()=>orderEnvelope({...r,depth:{...r.depth,limit:'510000'}},wallet.address,deposit,now))
 assert.equal(validCheck({ticker,outcome:'Up',side:'SELL',spend:'10000000'}),false)
 assert.equal((await review('BUY',{spend:'1000000'})).depth.makerAmount,'1000000')
 await assert.rejects(review('BUY',{spend:'26010000'}))
 await assert.rejects(review('BUY',{spend:'10000001'}))
})
for(const side of ['BUY','SELL'])test(side+' delayed Circle response requires fresh checks within original terms',async()=>{
 const r=await review(side)
 const env=orderEnvelope(r,wallet.address,deposit,now)
 const {domain,types:{Order,TypedDataSign},message}=env.circleData
 const sig=await wallet.signTypedData(domain,{Order,TypedDataSign},message)
 const later=now+30000
 const updated=await review(side,{},later)
 const worse=await review(side,{},later,side==='BUY'?{asks:[{price:'0.53',size:'100'}]}:{bids:[{price:'0.50',size:'100'}]})
 const better=await review(side,{},later,side==='BUY'?{asks:[{price:'0.51',size:'100'}],bids:[]}:{bids:[{price:'0.52',size:'100'}],asks:[]})
 const sign=(refreshed,addr=deposit)=>signedOrder(env,sig,refreshed,wallet.address,addr,later)
 await assert.rejects(sign(r))
 await assert.rejects(sign(worse))
 await assert.rejects(sign(updated,wallet.address))
 await assert.rejects(sign({...updated,reason:'reserved'}))
 for(const patch of [{asset:'99'},{condition:'wrong'},{rate:'1'},{bookStep:'1'},{makerAmount:'1'}])
   await assert.rejects(sign({...updated,depth:{...updated.depth,...patch}}))
 assert.deepEqual(await sign(updated),await sign(better))
})

test('V2 immediate small orders preserve maker, precision, fee and FOK policy',async()=>{
 const {boundedDepth}=await import('../api/pocket/polymarket-order-flow.ts')
 for(const [side,input] of [['BUY',{spend:'1000000'}],['SELL',{shares:'20000'}],['SELL',{shares:'10000'}]]){
  const r=await review(side,input)
  r.depth=boundedDepth(r.depth)
  const env=orderEnvelope(r,wallet.address,deposit,now)
  const {domain,types:{Order,TypedDataSign},message}=env.circleData
  const sig=await wallet.signTypedData(domain,{Order,TypedDataSign},message)
  const payload=await signedOrder(env,sig,r,wallet.address,deposit,now+250)
  assert.equal(payload.orderType,'FOK')
  assert.equal(String(payload.order.makerAmount),input.spend??input.shares)
  assert.ok(BigInt(r.depth.minimumReceived)>0n)
  assert.ok(BigInt(r.depth.shares)<5000000n)
  assert.ok(BigInt(r.depth.estimatedFee)>0n)
 }
 await assert.rejects(review('BUY',{spend:'990000'}))
 await assert.rejects(review('SELL',{shares:'9999'}))
 await assert.rejects(review('SELL',{shares:'10000'},now,{bids:[]}))
 await assert.rejects(review('BUY',{spend:'1000000'},now,{asks:[{price:'0.80',size:'1'}]}))
})
