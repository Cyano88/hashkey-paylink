import {randomUUID,createHash} from 'node:crypto'
import {getAddress,maxUint256,encodeFunctionData,erc20Abi,parseAbi,recoverTypedDataAddress,type Address,type Hex} from 'viem'
import {mutateDurableJson,readDurableJson} from '../render-durable-store.js'
import {tradingSnapshot,exchanges} from './polymarket-credentials.js'
import {cash} from './polymarket-cash.js'
import {depositRelay,expiredUnused,RelayRefused} from './polymarket-withdraw.js'
import {validCheck,type CheckOrder} from './polymarket-order-check.js'

type Wallet={id:string;address:Address;walletId:string;deposit:Address}
type Job={id:string;input:CheckOrder;nonce:string;deadline:string;stage:'sign'|'checking'|'failed'|'ready'|'refresh';relayId?:string}
type Journal={read:(key:string)=>Promise<Job|undefined>;update:(key:string,f:(j:Job|undefined)=>Job)=>Promise<Job>}
const durable:Journal={read:k=>readDurableJson<Job>(k),update:(k,f)=>mutateDurableJson<Job>(k,f)}
const manager=getAddress('0x006F54F7f9A22e0000CC2AB60031000000ae9fEF')
const exchange=getAddress(exchanges.v2)
function check(x:unknown):asserts x{if(!x)throw Error('Check trading permission.')}
export function permissionBatch(deposit:Address,side:CheckOrder['side'],nonce:string,deadline:string){
 check((side==='BUY'||side==='SELL')&&typeof nonce==='string'&&/^(0|[1-9]\d{0,77})$/.test(nonce)&&BigInt(nonce)<=maxUint256&&/^\d{10}$/.test(deadline))
 const wallet=getAddress(deposit)
 const call=side==='BUY'
  ?{target:getAddress(cash.token),value:'0',data:encodeFunctionData({abi:erc20Abi,functionName:'approve',args:[exchange,maxUint256]})}
  :{target:manager,value:'0',data:encodeFunctionData({abi:parseAbi(['function setApprovalForAll(address operator,bool approved)']),functionName:'setApprovalForAll',args:[exchange,true]})}
 return {domain:{name:'DepositWallet',version:'1',chainId:137,verifyingContract:wallet},primaryType:'Batch' as const,
  types:{Call:[{name:'target',type:'address'},{name:'value',type:'uint256'},{name:'data',type:'bytes'}],
   Batch:[{name:'wallet',type:'address'},{name:'nonce',type:'uint256'},{name:'deadline',type:'uint256'},{name:'calls',type:'Call[]'}]},
  message:{wallet,nonce,deadline,calls:[call]}}
}
type Policy={eligible:(side:CheckOrder['side'])=>Promise<boolean>;approve:(token:string,id:string)=>Promise<boolean>}
async function inspect(w:Wallet,input:CheckOrder){
 const r=await tradingSnapshot(w,'v2',undefined,undefined,undefined,{wallet:w.deposit,input,permission:true})
 check(r.state==='permission')
 return r.reason
}
export function permissions(w:Wallet,policy:Policy,db=durable,relay=depositRelay,review=inspect,now=Date.now,unused=expiredUnused){
 const key='pocket:pm-permission:1:'+createHash('sha256').update(JSON.stringify([w.id,w.walletId,w.address,w.deposit])).digest('hex')
 async function load(id:string){
  const job=await db.read(key)
  check(job&&job.id===id)
  return job
 }
 async function change(j:Job,patch:Partial<Job>){
  return db.update(key,old=>{
   check(old&&old.id===j.id&&old.stage===j.stage)
   return {...old,...patch}
  })
 }
 function view(j:Job){return {id:j.id,state:j.stage,side:j.input.side}}
 async function prepare(input:CheckOrder,proof:string,step:(s:string)=>void=()=>{}){
  step('eligibility')
  check(validCheck(input)&&(input.side==='SELL'||input.spend)&&await policy.eligible(input.side)===true)
  // One wallet journal covers both sides and survives market changes and app restarts.
  const previous=await db.read(key)
  if(previous?.stage==='checking'){
   step('reconcile')
   const result=await status(previous.id)
   check(result.state!=='checking')
  }
  step('allowance')
  const reason=await review(w,input)
  if(reason==='checked')return {state:'refresh' as const,side:input.side}
  check(reason==='approval')
  step('payment-proof')
  check(proof&&await policy.approve(proof,w.id)===true)
  step('relay-nonce')
  const nonce=await relay.nonce(w.address),deadline=String(Math.floor(now()/1000)+600)
  const batch=permissionBatch(w.deposit,input.side,nonce,deadline)
  step('journal')
  const j=await db.update(key,old=>{
   check(old?.id===previous?.id&&old?.stage!=='checking')
   return {id:randomUUID(),stage:'sign',input,nonce,deadline}
  })
  return {...view(j),batch}
 }
 async function submit(id:string,signature:Hex){
  const j=await load(id)
  if(j.stage!=='sign')return view(j)
  check(/^0x[0-9a-f]{130}$/i.test(signature)&&await policy.eligible(j.input.side)===true)
  if(signature.endsWith('00')||signature.endsWith('01'))signature=(signature.slice(0,-2)+(signature.endsWith('00')?'1b':'1c')) as Hex
  const batch=permissionBatch(w.deposit,j.input.side,j.nonce,j.deadline)
  check(await recoverTypedDataAddress({...batch,signature})===getAddress(w.address))
  check(await relay.nonce(w.address)===j.nonce)
  const send=await relay.prepare(JSON.stringify({type:'WALLET',from:w.address,to:relay.factory,nonce:j.nonce,signature,
   depositWalletParams:{depositWallet:w.deposit,deadline:j.deadline,calls:batch.message.calls}}))
  check(Number(j.deadline)*1000>now()+5000)
  const pending=await change(j,{stage:'checking'})
  try{
   const relayId=(await send()).transactionID
   check(typeof relayId==='string'&&/^[a-zA-Z0-9_-]{1,128}$/.test(relayId))
   return view(await change(pending,{relayId}))
  }catch(error){
   if(error instanceof RelayRefused)return view(await change(pending,{stage:'failed'}))
   return view(pending)
  }
 }
 async function status(id:string){
  // Recovery runs after a submission attempt. A newer journal must remain untouched.
  const j=await db.read(key)
  if(!j||j.id!==id)return {id,state:'refresh' as const}
  // If the request never reached the relay reservation, retire its signature atomically.
  // A late submit must win sign -> checking before sending or stop without relaying.
  if(j.stage==='sign')return view(await change(j,{stage:'failed'}))
  if(j.stage!=='checking')return view(j)
  let confirmed=false
  if(j.relayId){
   const rows=await relay.lookup(j.relayId).catch(()=>undefined)
   const row=Array.isArray(rows)&&rows.find(x=>x.transactionID===j.relayId)
   confirmed=row?.state==='STATE_CONFIRMED'&&/^0x[0-9a-f]{64}$/i.test(row.transactionHash)
   if(row&&['STATE_FAILED','STATE_INVALID'].includes(row.state))return view(await change(j,{stage:'failed'}))
  }
  // A relayer acknowledgment cannot authorize trading. Require a fresh venue check.
  const reason=await review(w,j.input).catch(()=>undefined)
  if(reason==='checked')return view(await change(j,{stage:'ready'}))
  // A closed market can no longer be quoted. Require another review, never infer permission from the relay.
  if(confirmed)return view(await change(j,{stage:'refresh'}))
  if(Number(j.deadline)*1000<now()){
   if(await unused(w.deposit,j.nonce,j.deadline))return view(await change(j,{stage:'failed'}))
   if(BigInt(await relay.nonce(w.address))>BigInt(j.nonce))return view(await change(j,{stage:'refresh'}))
  }
  return view(j)
 }
 return {prepare,submit,status}
}
