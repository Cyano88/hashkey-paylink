import test from 'node:test'
import assert from 'node:assert/strict'
import {Wallet,Interface,MaxUint256} from 'ethers'
import {permissions} from '../api/pocket/polymarket-permission.ts'
import {validCommand} from '../api/pocket/polymarket-order-request.ts'

function fixture(side){
 const signer=Wallet.createRandom(),deposit=Wallet.createRandom().address
 const wallet={id:'alice',walletId:'verified',address:signer.address,deposit}
 const input={ticker:'PMBTC5M-1798366200',side,outcome:'Up',...(side==='BUY'?{spend:'10000000'}:{shares:'10000000'})}
 const state={now:1798366200000,eligible:true,reason:'approval',posts:0,nonce:'1',relay:'STATE_PENDING'}
 let row
 const db={read:async()=>row,update:async(k,f)=>row=structuredClone(f(row))}
 const policy={eligible:async()=>state.eligible,approve:async proof=>proof==='valid'}
 const relay={nonce:async()=>state.nonce,factory:'fixture',prepare:async body=>async()=>{
  state.posts++;state.body=JSON.parse(body)
  if(state.lost)throw Error('timeout')
  return {transactionID:'ref'}
 },lookup:async()=>[{transactionID:'ref',state:state.relay,transactionHash:'0x'+'1'.repeat(64)}]}
 const api=permissions(wallet,policy,db,relay,async()=>state.reason,()=>state.now,async()=>true)
 return {api,state,input,deposit,sign:({batch:b})=>signer.signTypedData(b.domain,b.types,b.message)}
}
for(const side of ['BUY','SELL']){
 test(side+' only grants the required permission, once, and confirms via a fresh exchange check',async()=>{
  const {api,state,input,deposit,sign}=fixture(side)
  assert.equal(validCommand({action:'permission',input,spender:'override'}),false)
  await assert.rejects(api.prepare(input,'wrong'))
  state.eligible=false
  await assert.rejects(api.prepare(input,'valid'))
  state.eligible=true
  const r=await api.prepare(input,'valid')
  assert.equal(r.batch.domain.verifyingContract,deposit)
  const calls=r.batch.message.calls
  assert.equal(calls.length,1)
  assert.equal(calls[0].value,'0')
  const buy=side==='BUY'
  assert.equal(calls[0].target.toLowerCase(),buy?'0xc011a7e12a19f7b1f670d46f03b03f3342e82dfb':'0x006f54f7f9a22e0000cc2ab60031000000ae9fef')
  const abi=new Interface(['function approve(address,uint256)','function setApprovalForAll(address,bool)'])
  const [spender,amount]=abi.decodeFunctionData(buy?'approve':'setApprovalForAll',calls[0].data)
  assert.equal(spender.toLowerCase(),'0xe3333700ca9d93003f00f0f71f8515005f6c00aa')
  assert.equal(amount,buy?MaxUint256:true)
  const sig=await sign(r)
  await Promise.allSettled([api.submit(r.id,sig),api.submit(r.id,sig)])
  assert.equal(state.posts,1)
  assert.deepEqual(state.body.depositWalletParams.calls,calls)
  assert.equal((await api.status(r.id)).state,'checking')
  state.reason='checked'
  assert.equal((await api.status(r.id)).state,'ready')
  assert.deepEqual(await api.prepare(input,'valid'),{state:'refresh',side})
 })
 test(side+' rejects changed nonce and expired signature before relay',async()=>{
  const {api,state,input,sign}=fixture(side)
  const r=await api.prepare(input,'valid'),sig=await sign(r)
  state.nonce='2'
  await assert.rejects(api.submit(r.id,sig))
  state.nonce='1';state.now+=601000
  await assert.rejects(api.submit(r.id,sig))
  assert.equal(state.posts,0)
 })
 test(side+' lost response cannot replay and finalized unused nonce releases pending state',async()=>{
  const {api,state,input,sign}=fixture(side)
  const r=await api.prepare(input,'valid'),sig=await sign(r)
  state.lost=true
  await api.submit(r.id,sig)
  await api.submit(r.id,sig)
  assert.equal(state.posts,1)
  state.now+=601000
  assert.equal((await api.status(r.id)).state,'failed')
 })
}
