import test from 'node:test'
import assert from 'node:assert/strict'
import {createPublicClient,http,encodeAbiParameters,padHex,zeroHash} from 'viem'
import {polygon} from 'viem/chains'
import {settlementLeg,verifySettlement} from '../api/pocket/polymarket-settlement.ts'
const token='0xc011a7e12a19f7b1f670d46f03b03f3342e82dfb',exchange='0xe3333700ca9d93003f00f0f71f8515005f6c00aa'
const manager='0x006f54f7f9a22e0000cc2ab60031000000ae9fef'
const hash='0x'+'1'.repeat(64),order='0x'+'2'.repeat(64),wallet='0x'+'3'.repeat(40)
const w=padHex(wallet),e=padHex(exchange)
function event(address,topics,...amounts){
 return {address,topics,transactionHash:hash,blockHash:hash,removed:false,data:encodeAbiParameters(amounts.map(()=>({type:'uint256'})),amounts)}
}
function fixture(buy){
 const amounts=[buy?0n:1n,12n,buy?5000000n:10000000n,buy?10000000n:5000000n]
 const sender=buy?w:e,recipient=buy?e:w
 const logs=[
  event(token,['0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef',sender,recipient],buy?5100000n:4900000n),
  event(manager,['0xc3d58168c5ae7397731d063d5bbf3d657854427343f4c083240f7aacaa2d0f62',e,recipient,sender],12n,10000000n),
  event(exchange,['0xd543adfd945773f1a62f74f0ee55a5e3b9b1a28262980ba90b1a89f2ea84d8ee',order,w,e],...amounts,100000n,0n,0n),
  event(exchange,['0x174b3811690657c217184f89418266767c87e4805d09680c39fc9c031c0cab7c',order,w],...amounts)
 ]
 const env={typed:{message:{contents:{side:Number(!buy),maker:wallet,tokenId:12n,makerAmount:amounts[2],takerAmount:amounts[3]}}},orderHash:order,required:'5100000'}
 return {receipt:{status:'success',transactionHash:hash,blockHash:hash,logs},env}
}
for(const buy of [true,false])test((buy?'buy':'sell')+' requires exact verified wallet movements and exchange evidence',async()=>{
 const {receipt,env}=fixture(buy)
 const fills=['3000000','7000000'].map(shares=>({transaction:hash,shares}))
 let calls=0
 const result=await verifySettlement(env,fills,async()=>{calls++;return {receipt}})
 assert.equal(calls,1)
 assert.deepEqual(result,{grossUnits:'5000000',netUnits:buy?'5100000':'4900000',feeUnits:'100000'})
 const verify=logs=>settlementLeg({...receipt,logs},hash,order,wallet,12n,buy,10000000n)
 for(const log of receipt.logs){
  assert.throws(()=>verify(receipt.logs.filter(l=>l!==log)))
  assert.throws(()=>verify([...receipt.logs,log]))
  assert.throws(()=>verify(receipt.logs.map(l=>l===log?{...l,removed:true}:l)))
 }
 await assert.rejects(verifySettlement({...env,orderHash:zeroHash},fills,async()=>({receipt})))
 await assert.rejects(verifySettlement(env,fills,async()=>undefined))
 if(buy)await assert.rejects(verifySettlement({...env,required:'5099999'},fills,async()=>({receipt})))
})
test('public ExchangeV3 Polygon trades match fees and final pUSD movements',{skip:!process.env.LIVE_POLY_READ},async()=>{
 const rpc=createPublicClient({chain:polygon,transport:http(undefined,{retryCount:0})})
 const fixtures=[
 ['0x59c3249f5f8929e24fa97e31f89b0438ebe67a8c5ce6c84dc7e1fc1c48e9ef02','0x0aa684ca9a8fca74bc55b575f03fba631cf6ca544ad732528f6859d7261ba66b','0x983eedfbd75803602e4a6e6ea9aab6dc6b9c6748',636967336678791973290315214381148126288193499224309492598430895085251985409n,true,25159500000n,{gross:11905207500n,fee:313589503n,net:12218797003n}],
 ['0x115e0eacd7b3a261c65f419452a4ed19b2c344f9c0dfc86fc549308bab8f9b14','0x83927a16bd4ea2bb63c258cb525cb2b48944d91fc00c942d3626582882bbe160','0x6fd089a1556cdda1ad5efef08f997a03c7c0a85b',760526898646219786408047622436432418714422422285378027076900352535337893889n,false,32000000n,{gross:21120000n,fee:71808n,net:21048192n}]
 ]
 const head=await rpc.getBlock({blockTag:'finalized'})
 for(const [tx,...args] of fixtures){
  const expected=args.pop()
  const receipt=await rpc.getTransactionReceipt({hash:tx})
  assert.ok(head.number>=receipt.blockNumber)
  assert.deepEqual(settlementLeg(receipt,tx,...args),expected)
 }
})

import {recoverFullFill} from '../api/pocket/polymarket-settlement.ts'
for(const buy of [true,false])test('recover '+(buy?'buy':'sell')+' only from a complete matching finalized exchange receipt',async()=>{
 const {env,receipt}=fixture(buy)
 const proof=async()=>({receipt})
 const result=await recoverFullFill(env,hash,10000000n,proof)
 assert.equal(result.state,'confirmed')
 assert.equal(result.fills[0].shares,'10000000')
 assert.equal(result.settlement.netUnits,buy?'5100000':'4900000')
 assert.equal(await recoverFullFill(env,hash,9000000n,proof),undefined)
 await assert.rejects(recoverFullFill(env,hash,10000000n,async()=>undefined))
 await assert.rejects(recoverFullFill({...env,orderHash:zeroHash},hash,10000000n,proof))
 if(buy){
  env.typed.message.contents.makerAmount+=1n
  assert.equal(await recoverFullFill(env,hash,10000000n,proof),undefined)
 }
})
