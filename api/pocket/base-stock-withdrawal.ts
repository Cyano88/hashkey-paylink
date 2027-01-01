import {randomUUID} from 'node:crypto'
import {formatUnits,createPublicClient,http,isAddress,zeroAddress,parseAbi,encodeFunctionData,decodeEventLog,erc20Abi,toEventSelector,type Address,type Hex,type TransactionReceipt} from 'viem'
import {base} from 'viem/chains'
import type {Request,Response} from 'express'
import {baseStocks} from './base-stock-assets.js'
import {baseStockOperation} from './base-stock-sale-proof.js'
import {stockStatus} from './base-stock-registry.js'

import {evmGasRecipient} from '../../src/lib/platformFees.js'
import {nativeFeeToUsdcUnits,readNativeUsdcRate} from '../payment-network-fees.js'

const usdc='0x833589fcd6edb6e08f4c7c32d4f71b54bda02913'
const treasury=evmGasRecipient({feeRoutingVersion:2})
const maxGasUsdc=2_000_000n // Mirror the Base policy, including a wallet's first operation.
const scale=10n**18n
const contracts=new Set(Object.values(baseStocks).map(v=>v.address.toLowerCase()))
const abi=parseAbi(['function uiMultiplier() view returns (uint256)','function executeBatch((address target,uint256 value,bytes data)[] calls)'])
const transfer=toEventSelector('Transfer(address,address,uint256)')
type Draft={symbol:string;address:string;pocketId?:string;shareUnits:string;max:boolean}
type Plan=Draft&{sender:Address;walletId:string;asset:Address;raw:string;ratio:string}
type Quoted=Plan&{fee:string;feeRecipient?:Address}
type RecordState=Quoted&{id:string;owner:string;expires:number;stage:'review'|'issuing'|'approval'|'sent'|'failed';challenge?:string;hash?:string;sentAt?:number}
// Legacy rows are single records. Keep unresolved siblings under the same atomic owner lock.
type SentRecord=Pick<RecordState,'stage'|'owner'|'sender'|'walletId'|'symbol'|'asset'|'address'|'pocketId'|'shareUnits'|'raw'|'fee'|'hash'|'sentAt'|'expires'>
type Journal=RecordState&{previous?:RecordState[];archive?:SentRecord[]}
function records(j?:Journal):RecordState[]{
 if(!j)return []
 const {previous=[],archive:_,...latest}=j
 return [latest,...previous]
}
function samePayment(r:RecordState,d:Draft){
 return (r.stage==='issuing'||r.stage==='approval')&&sameDraft(r,d)
}
function sameDraft(r:RecordState,d:Draft){
 return r.symbol===d.symbol&&r.address.toLowerCase()===d.address.toLowerCase()&&r.shareUnits===d.shareUnits
}
function check(v:unknown):asserts v {if(!v)throw Error('Withdrawal unavailable')}
export function withdrawalPlan(d:Draft,sender:Address,walletId:string,balance:bigint,ratio:bigint):Plan{
 check(typeof d.symbol==='string'&&Object.hasOwn(baseStocks,d.symbol)&&typeof d.max==='boolean'&&typeof d.shareUnits==='string'&&/^[1-9]\d{0,25}$/.test(d.shareUnits))
 check(isAddress(sender)&&sender!==zeroAddress&&walletId&&typeof d.address==='string'&&isAddress(d.address)&&d.address!==zeroAddress&&
  d.address.toLowerCase()!==sender.toLowerCase()&&!contracts.has(d.address.toLowerCase()))
 check(d.pocketId===undefined||typeof d.pocketId==='string'&&/^[a-z0-9]{3,20}$/.test(d.pocketId))
 check(ratio>0n&&balance>0n)
 const shares=BigInt(d.shareUnits)
 const raw=d.max?balance:(shares*scale+ratio-1n)/ratio
 // Never round the approved shares up or silently sweep a changed balance.
 check(raw>0n&&raw<=balance&&raw*ratio/scale===shares)
 return {sender,walletId,symbol:d.symbol,asset:baseStocks[d.symbol].address as Address,address:d.address,
  ...(d.pocketId?{pocketId:d.pocketId}:{}),shareUnits:d.shareUnits,max:d.max,raw:String(raw),ratio:String(ratio)}
}
export function withdrawalData(p:Quoted){
 check(baseStocks[p.symbol]?.address===p.asset&&isAddress(p.address))
 const data=encodeFunctionData({abi:erc20Abi,functionName:'transfer',args:[p.address,BigInt(p.raw)]})
 const calls=[{target:p.asset,value:0n,data}]
 if(p.pocketId)check(p.fee==='0'&&!p.feeRecipient)
 else{
  check(p.feeRecipient===treasury&&/^[1-9]\d{0,18}$/.test(p.fee))
  calls.push({target:usdc,value:0n,data:encodeFunctionData({abi:erc20Abi,functionName:'transfer',args:[treasury,BigInt(p.fee)]})})
 }
 return encodeFunctionData({abi,functionName:'executeBatch',args:[calls]})
}
export function delivered(r:TransactionReceipt,p:Quoted){
 if(!baseStockOperation(r,p.sender))return false
 if(p.pocketId?p.fee!=='0':!p.feeRecipient||!p.fee||BigInt(p.fee)<=0n)return false
 let matches=0,fees=0
 for(const l of r.logs){
  if(l.topics[0]!==transfer||l.topics.length!==3)continue
  if(l.removed||l.transactionHash!==r.transactionHash||l.blockHash!==r.blockHash)return false
  const {args}=decodeEventLog({abi:erc20Abi,eventName:'Transfer',topics:l.topics,data:l.data,strict:true})
  if(args.from.toLowerCase()!==p.sender.toLowerCase())continue
  if(l.address.toLowerCase()===usdc){
   if(!p.feeRecipient||args.to.toLowerCase()!==p.feeRecipient.toLowerCase()||args.value!==BigInt(p.fee))return false
   fees++
   continue
  }
  if(l.address.toLowerCase()!==p.asset.toLowerCase()||args.to.toLowerCase()!==p.address.toLowerCase()||args.value!==BigInt(p.raw))return false
  matches++
 }
 return matches===1&&fees===(p.pocketId?0:1)
}
export function stockWithdrawalsEnabled(){
 return process.env.POCKET_BASE_STOCK_WITHDRAWALS==='true'&&process.env.POCKET_BASE_STOCK_SPONSORSHIP_VERIFIED==='true'&&!!process.env.PRIVATE_RPC_URL
}
async function client(){
 const rpc=createPublicClient({chain:base,transport:http(process.env.PRIVATE_RPC_URL,{retryCount:0,timeout:5000})})
 check(await rpc.getChainId()===base.id)
 return rpc
}
async function resolve(owner:string,d:Draft){
 const {circleLinkKey,readCircleLink}=await import('../privy-circle-link.js')
 async function wallet(user:string){
  const link=await readCircleLink(circleLinkKey(user,'base','payment'))
  check(link?.privyUserId===user&&link.chain==='base'&&link.purpose==='payment'&&link.circleBlockchain==='BASE'&&link.circleWalletId&&isAddress(link.circleWalletAddress))
  return link
 }
 const from=await wallet(owner)
 check(typeof d.symbol==='string'&&Object.hasOwn(baseStocks,d.symbol)&&typeof d.address==='string'&&isAddress(d.address))
 if(d.pocketId!==undefined){
  check(typeof d.pocketId==='string'&&/^[a-z0-9]{3,20}$/.test(d.pocketId))
  const {localCurrencyProfileRepository}=await import('../local-currency-profile.js')
  const profile=await localCurrencyProfileRepository.getByPocketId(d.pocketId)
  check(profile&&profile.privyUserId!==owner&&profile.pocketId?.toLowerCase()===d.pocketId)
  check((await wallet(profile.privyUserId)).circleWalletAddress.toLowerCase()===d.address.toLowerCase())
 }
 const token=baseStocks[d.symbol]
 check(await stockStatus(d.symbol,token)==='active')
 const rpc=await client(),address=token.address as Address,sender=from.circleWalletAddress as Address
 const [balance,ratio,available]=await rpc.multicall({allowFailure:false,contracts:[
  {address,abi:erc20Abi,functionName:'balanceOf',args:[sender]},{address,abi,functionName:'uiMultiplier'},
  {address:usdc,abi:erc20Abi,functionName:'balanceOf',args:[sender]}]})
 const plan=withdrawalPlan(d,sender,from.circleWalletId,balance,ratio)
 const result=await rpc.simulateContract({address,account:sender,abi:erc20Abi,functionName:'transfer',args:[d.address,BigInt(plan.raw)]})
 check(result.result===true)
 return {plan,available}
}

// Quote the entire sponsored batch. No percentage charge or recipient deduction.
async function quote(plan:Plan,available:bigint,userToken:string):Promise<Quoted|null>{
 if(plan.pocketId)return {...plan,fee:'0'}
 if(!available)return null
 check(typeof userToken==='string'&&userToken.trim()&&userToken.length<=8000)
 const {ownedBatchEstimator}=await import('../circle-solana-email.js')
 const [estimate,rate]=await Promise.all([
  ownedBatchEstimator({chain:'base',userToken,walletId:plan.walletId,walletAddress:plan.sender}),
  readNativeUsdcRate('ethereum')
 ])
 const batch=(units:bigint)=>({...plan,fee:String(units),feeRecipient:treasury})
 const gas=async(units:bigint)=>nativeFeeToUsdcUnits(await estimate(withdrawalData(batch(units))),rate)
 const first=await gas(1n)
 check(first<=maxGasUsdc)
 if(first>available)return null
 const fee=await gas(first)
 check(fee<=maxGasUsdc)
 return fee>available?null:batch(fee)
}

function view(r:RecordState){
 return {state:r.stage,id:r.id,symbol:r.symbol,address:r.address,pocketId:r.pocketId,shareUnits:r.shareUnits,expires:r.expires,fee:r.fee,hash:r.hash,sender:r.sender,sentAt:r.sentAt}
}
export default async function withdraw(req:Request,res:Response){
 res.setHeader('Cache-Control','private, no-store')
 try{
  const {verifiedPrivyUser}=await import('../local-currency-profile.js')
  const {userId:owner}=await verifiedPrivyUser(req)
  if(!owner)return res.status(401).json({state:'sign-in'})
  const {readDurableJson,mutateDurableJson}=await import('../render-durable-store.js')
  const key='stocks:withdrawal:base:v1:'+owner
  const b=req.body
  const update=async(fn:(old?:RecordState)=>RecordState)=>{
   const journal=await mutateDurableJson<Journal>(key,current=>{
    const rows=records(current)
    const index=rows.findIndex(row=>row.id===b.id&&row.owner===owner)
    check(index>=0)
    rows[index]=fn(rows[index])
    return {...rows[0],previous:rows.slice(1),archive:current?.archive}
   })
   const row=records(journal).find(row=>row.id===b.id)
   check(row)
   return row
  }
  const checking=b.action==='check'
  if(!checking&&!stockWithdrawalsEnabled())return res.status(503).json({state:'unavailable'})
  if(b.action==='review'){
   const active=records(await readDurableJson<Journal>(key)).find(row=>samePayment(row,b))
   if(active)return res.json(view(active))
   const {plan,available}=await resolve(owner,b)
   const quoted=await quote(plan,available,b.userToken)
   if(!quoted)return res.status(409).json({state:'insufficient-usdc'})
   const r=await mutateDurableJson<Journal>(key,old=>{
    const rows=records(old)
    if(old&&rows.some(row=>samePayment(row,quoted)))return old
    const pending=rows.filter(row=>row.stage==='issuing'||row.stage==='approval')
    const recent=rows.filter(row=>row.stage!=='issuing'&&row.stage!=='approval'&&
      (row.stage!=='review'||(row.expires>Date.now()&&!sameDraft(row,quoted)))).slice(0,8)
    const previous=[...pending,...recent.slice(0,Math.max(0,63-pending.length))]
    // Bound storage without dropping any unresolved challenge.
    check(previous.length<64)
    const archive=sentHistory(old)
    return {...quoted,owner,id:randomUUID(),stage:'review',expires:Date.now()+120000,previous,archive}
   })
   return res.json(view(records(r).find(row=>samePayment(row,quoted))??r))
  }
  let r=records(await readDurableJson<Journal>(key)).find(row=>row.id===b.id)
  if(!r||r.owner!==owner||r.id!==b.id)return res.status(404).json({state:'unavailable'})
  if(r.stage==='sent'||r.stage==='failed')return res.json(view(r))
  check(typeof b.userToken==='string'&&b.userToken.trim()&&b.userToken.length<=8000)
  const session={chain:'base' as const,walletId:r.walletId,walletAddress:r.sender,userToken:b.userToken}
  if(checking){
   if(r.stage==='issuing'){
    const {recoverCircleNativeSendChallenge}=await import('../circle-solana-email.js')
    const recovered=await recoverCircleNativeSendChallenge({...session,refId:'pocket:stock-withdraw:'+r.id})
    if(!recovered)return res.json(view(r))
    r=await update(old=>{
     check(old?.owner===owner&&old.id===b.id)
     return old.stage==='issuing'?{...old,stage:'approval',challenge:recovered}:old
    })
   }
   if(r.stage!=='approval'||!r.challenge)return res.json(view(r))
   const {readCircleEvmChallenge}=await import('../circle-solana-email.js')
   const proof=await readCircleEvmChallenge({...session,stockCheck:true,challengeId:r.challenge})
   if(proof.status==='awaiting_approval'){
    // Only a foreground retry can refresh Pocket's display window. Never replace,
    // extend or expose the Circle challenge here. Confirm still needs fresh proof.
    const original=r
    if(b.forReview===true&&stockWithdrawalsEnabled()&&original.expires<=Date.now()+15000){
     const refreshed=await update(old=>{
      check(old?.id===original.id&&old.owner===owner)
      if(old.stage!=='approval'||old.challenge!==original.challenge||old.expires!==original.expires)return old
      return {...old,expires:Date.now()+120000}
     })
     if(refreshed.stage!=='approval'||refreshed.challenge!==original.challenge)return res.json(view(refreshed))
     return res.json({...view(refreshed),awaitingApproval:true})
    }
    return res.json({...view(original),awaitingApproval:true})
   }
   const finish=(stage:'failed'|'sent',hash?:string,sentAt?:number)=>update(old=>{
    check(old&&old.id===b.id&&old.owner===owner)
    return old.stage==='approval'?{...old,stage,hash,sentAt}:old
   })
   if(proof.status==='failed'&&(('notSubmitted'in proof&&proof.notSubmitted)||('stockFailure'in proof&&proof.stockFailure)))return res.json(view(await finish('failed')))
   if('txHash'in proof&&proof.txHash&&/^0x[0-9a-f]{64}$/i.test(proof.txHash)){
    const rpc=await client()
    const receipt=await rpc.getTransactionReceipt({hash:proof.txHash as Hex})
    if(receipt.transactionHash.toLowerCase()===proof.txHash.toLowerCase()&&delivered(receipt,r)){
     const block=await rpc.getBlock({blockNumber:receipt.blockNumber})
     if(block.hash===receipt.blockHash){
      const sent=await finish('sent',receipt.transactionHash,Number(block.timestamp)*1000)
      if(sent.stage==='sent'){
       try{
        const {queueStockReceipt,recordStockCredit,stockCredit}=await import('./base-stock-received.js')
        await Promise.all([
         recordStockCredit(stockCredit(sent.address,sent.asset,receipt.transactionHash,Number(block.timestamp)*1000,sent.sender,BigInt(sent.raw),BigInt(sent.ratio))),
         queueStockReceipt(sent.address,sent.asset,receipt.transactionHash,Date.now()),
         queueStockReceipt(sent.sender,sent.asset,receipt.transactionHash,Date.now(),true),
        ])
       }catch{console.warn('[stock-withdrawal] receipt notification deferred to wallet event')}
      }
      return res.json(view(sent))
     }
    }
   }
   return res.json(view(r))
  }
  check(b.action==='confirm'&&(r.stage==='review'||r.stage==='approval'))
  if(r.expires<=Date.now())return res.json({state:'expired'})
  const token=req.get('x-pocket-payment-approval')
  const {consumePocketPaymentApproval}=await import('./payment-security.js')
  check(token&&await consumePocketPaymentApproval(token,owner))
  const {plan:current,available}=await resolve(owner,r)
  check(current.sender===r.sender&&current.walletId===r.walletId&&current.raw===r.raw&&current.asset===r.asset&&current.ratio===r.ratio)
  const {prepareCircleGasStationBatch}=await import('../circle-solana-email.js')
  if(r.stage==='approval'&&r.challenge){
   withdrawalData(r)
   if(available<BigInt(r.fee))return res.status(409).json({state:'insufficient-usdc'})
   const {readCircleEvmChallenge}=await import('../circle-solana-email.js')
   const currentState=await readCircleEvmChallenge({...session,stockCheck:true,challengeId:r.challenge})
   const latest=records(await readDurableJson<Journal>(key)).find(row=>row.id===b.id&&row.owner===owner)
   check(latest)
   const unsigned=currentState.status==='awaiting_approval'&&latest.stage==='approval'&&latest.challenge===r.challenge&&latest.expires>Date.now()
   return res.json({...view(latest),...(unsigned?{challengeId:r.challenge}:{})})
  }
  // Keep the reviewed fee fixed. Pocket absorbs gas changes before execution.
  const callData=withdrawalData(r)
  if(available<BigInt(r.fee))return res.status(409).json({state:'insufficient-usdc'})
  const batch=await prepareCircleGasStationBatch({...session,callData})
  const gasUnits=nativeFeeToUsdcUnits(batch.gas,await readNativeUsdcRate('ethereum'))
  if(gasUnits>maxGasUsdc||BigInt(r.fee)>maxGasUsdc){
   return res.json(view(await update(old=>{
    check(old?.owner===owner&&old.id===r.id&&old.stage==='review')
    return {...old,stage:'failed'}
   })))
  }
  await update(old=>{
   check(old?.owner===owner&&old.id===r.id&&old.stage==='review'&&old.expires>Date.now())
   return {...old,stage:'issuing'}
  })
  let challengeId:string|undefined
  try{
   const issued=await batch.issue({refId:'pocket:stock-withdraw:'+r.id,idempotencyKey:r.id})
   challengeId=issued.challengeId
  }catch(error){
   // Only an explicit provider rejection can unlock the next withdrawal.
   // Timeouts, conflicts and server errors must retain the recovery reference.
   const e=error as {status?:number;body?:{code?:number;data?:unknown}}
   if(![400,401,403,422].includes(e?.status??0)||!Number.isInteger(e.body?.code)||e.body?.data)throw error
   return res.json(view(await update(old=>{
    check(old?.owner===owner&&old.id===r.id)
    return old.stage==='issuing'?{...old,stage:'failed'}:old
   })))
  }
  check(challengeId)
  const saved=await update(old=>{
   check(old?.owner===owner&&old.id===r.id&&old.stage==='issuing')
   return {...old,stage:'approval',challenge:challengeId}
  })
  return res.json({...view(saved),challengeId})
 }catch{return res.status(409).json({state:'unavailable'})}
}

function sentHistory(j?:Journal){
 const seen=new Map<string,SentRecord>()
 for(const r of [...records(j),...(j?.archive??[])]){
  if(r.stage!=='sent'||!r.hash||seen.has(r.hash.toLowerCase()))continue
  const {stage,owner,sender,walletId,symbol,asset,address,pocketId,shareUnits,raw,fee,hash,sentAt,expires}=r
  seen.set(hash.toLowerCase(),{stage,owner,sender,walletId,symbol,asset,address,pocketId,shareUnits,raw,fee,hash,sentAt,expires})
 }
 return [...seen.values()].sort((a,b)=>(b.sentAt??b.expires)-(a.sentAt??a.expires)).slice(0,500)
}
export function sentActivity(j:Journal|undefined,owner:string,wallet:string,walletId:string){
 return sentHistory(j).flatMap(r=>{
  if(r.owner!==owner||r.walletId!==walletId||r.sender.toLowerCase()!==wallet.toLowerCase()||
     !r.hash||!/^0x[a-f0-9]{64}$/i.test(r.hash)||!isAddress(r.address)||
     baseStocks[r.symbol]?.address?.toLowerCase()!==r.asset.toLowerCase()||
     !/^[1-9][0-9]{0,25}$/.test(r.shareUnits)||!/^[0-9]{1,18}$/.test(r.fee))return []
  // Older confirmations have a review time only. The client prefers the matched ledger time.
  const at=r.sentAt??r.expires-120000
  if(!Number.isSafeInteger(at)||at<=0)return []
  return [{symbol:r.symbol,sender:r.sender,direction:'out' as const,quantity:r.raw?formatUnits(BigInt(r.raw),8):null,shares:formatUnits(BigInt(r.shareUnits),8),fee:formatUnits(BigInt(r.fee),6),
   txHash:r.hash,address:r.address,pocketId:r.pocketId,at,reviewTimeOnly:!r.sentAt}]
 })
}
export async function readSentActivity(owner:string,wallet:string,walletId:string){
 const {readDurableJson}=await import('../render-durable-store.js')
 return sentActivity(await readDurableJson<Journal>('stocks:withdrawal:base:v1:'+owner),owner,wallet,walletId)
}
