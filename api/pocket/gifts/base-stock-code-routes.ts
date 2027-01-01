import {randomUUID} from 'node:crypto'
import {getAddress,Interface} from 'ethers'
import type {stockCodes} from './base-stock-codes.js'
import {GiftError} from './types.js'

const batch=new Interface(['function executeBatch((address target,uint256 value,bytes data)[] calls)'])
type Issue=typeof import('../../circle-solana-email.js').createCircleGasStationEvmChallenge
type Services={
 refunds?:()=>Promise<void>
 funding?:Awaited<ReturnType<typeof import('./base-code-funding.js').stockCodeFunding>>
 codes:ReturnType<typeof stockCodes>
 escrow:string
 verifyDeployment:()=>Promise<boolean>
 simulate:(wallet:string,callData:string)=>Promise<boolean>
 consume:(proof:string,owner:string)=>Promise<boolean>
 wallet:(owner:string)=>Promise<{id:string;address:string}>
 issue:Issue
}
export function baseStockCodeRoutes(d:Services){
 const escrow=getAddress(d.escrow)
 async function authorize(owner:string,ip:string,code:string,userToken:string,proof:string){
  if(!userToken||userToken.length>8000)throw new GiftError(401,'Reconnect your Pocket wallet.')
  if(!proof||!await d.consume(proof,owner))throw new GiftError(403,'Confirm with your Pocket PIN or biometrics.')
  if(!await d.verifyDeployment())throw new GiftError(503,'Stock gifts are unavailable.')
  const tx=await d.codes.prepareClaim(owner,ip,code)
  const wallet=await d.wallet(owner)
  if(!wallet.id||getAddress(wallet.address)!==tx.from||tx.chainId!==8453||tx.value!==0n||tx.to!==escrow)
   throw new GiftError(409,'Check your gift again.')
  const callData=batch.encodeFunctionData('executeBatch',[[[escrow,0n,tx.data]]])
  if(await d.simulate(tx.from,callData)!==true)throw new GiftError(409,'Check your gift again.')
  const id=randomUUID()
  const result=await d.issue({chain:'base',walletId:wallet.id,walletAddress:tx.from,userToken,callData,
   refId:'stock-code:'+id,idempotencyKey:id,beforeIssue:async()=>{
    const current=await d.wallet(owner)
    if(current.id!==wallet.id||getAddress(current.address)!==tx.from)throw new GiftError(409,'Check your gift again.')
    if(d.funding)await d.funding.trackClaim(owner,tx.pool)
    if(tx.community&&d.funding)await d.funding.notices.watch(tx.pool)
   }})
  if(!result.challengeId)throw new GiftError(503,'Check your gift again.')
  return {id,challengeId:result.challengeId,phase:'awaiting_approval' as const}
 }
 async function fund(owner:string,id:string,userToken:string,proof:string){
  if(!d.funding||!userToken||userToken.length>8000)throw new GiftError(409,'Check your gift again.')
  const funding=d.funding
  if(!proof||!await d.consume(proof,owner))throw new GiftError(403,'Confirm with your Pocket PIN or biometrics.')
  if(!await d.verifyDeployment())throw new GiftError(503,'Stock gifts are unavailable.')
  const plan=await funding.validate(owner,id)
  const wallet=await d.wallet(owner)
  if(plan.walletId!==wallet.id||getAddress(wallet.address)!==plan.sender||
    !await d.simulate(plan.sender,plan.callData))throw new GiftError(409,'Check your gift again.')
  const result=await d.issue({chain:'base',walletId:wallet.id,walletAddress:plan.sender,userToken,
   idempotencyKey:id,refId:'stock-code-fund:'+id,callData:plan.callData,beforeIssue:async()=>{
    const current=await d.wallet(owner)
    if(current.id!==wallet.id||getAddress(current.address)!==plan.sender)throw new GiftError(409,'Check your gift again.')
    await funding.reserve(owner,id)
   }})
  if(!result.challengeId)throw new GiftError(503,'Check your gift again.')
  return {id,challengeId:result.challengeId,phase:'awaiting_approval' as const}
 }
 async function returnShares(owner:string,pool:string,userToken:string,proof:string){
  if(!d.funding||!owner||!userToken?.trim()||userToken.length>8000||!/^0x[0-9a-f]{64}$/.test(pool))
   throw new GiftError(400,'Choose an expired gift.')
  const funding=d.funding
  if(!proof||!await d.consume(proof,owner))throw new GiftError(403,'Confirm with your Pocket PIN or biometrics.')
  if(!await d.verifyDeployment())throw new GiftError(503,'Stock gifts are unavailable.')
  const wallet=await d.wallet(owner)
  const address=getAddress(wallet.address)
  async function check(){
   const g=await funding.returnable(owner,pool)
   if(!wallet.id||getAddress(g.sender)!==address)throw new GiftError(409,'Check your gift again.')
  }
  await check()
  // The only permissible call returns the pool remainder to its immutable original sender.
  const data=new Interface(['function refund(bytes32)']).encodeFunctionData('refund',[pool])
  const callData=batch.encodeFunctionData('executeBatch',[[[escrow,0n,data]]])
  if(!await d.simulate(address,callData))throw new GiftError(409,'Check your gift again.')
  const id=randomUUID()
  const result=await d.issue({chain:'base',walletId:wallet.id,walletAddress:address,userToken,callData,
   refId:'stock-code-return:'+id,idempotencyKey:id,beforeIssue:async()=>{
    const current=await d.wallet(owner)
    if(current.id!==wallet.id||getAddress(current.address)!==address)throw new GiftError(409,'Check your gift again.')
    await check()
   }})
  if(!result.challengeId)throw new GiftError(503,'Check your gift again.')
  return {id,challengeId:result.challengeId,phase:'awaiting_approval' as const}
 }
 async function open(owner:string,ip:string,code:string){
  if(!d.funding)throw new GiftError(503,'Stock gifts are unavailable.')
  const {pool,sender,recipientId}=await d.codes.personalOpen(owner,ip,code)
  await d.funding.notices.opened(pool,sender,recipientId)
 }
 const drain=d.funding?async(send:typeof import('../push-devices.js').sendPocketPush)=>d.funding!.notices.drain(send,d.funding!.funded):undefined
 async function reconcile(owner?:string,ip?:string){
  if(!d.funding)return
  const jobs=await d.funding.takeRecovery(owner)
  for(const job of jobs){
   try{
    await recoverBatch(job.owner,ip??'recovery:'+job.owner,job.id)
   }catch{
    // A failed lookup or allocation leaves the lease scheduled for retry.
    console.warn('[stock-codes] recovery deferred')
   }
  }
 }
 async function history(owner:string,ip?:string){
  if(!d.funding)throw new GiftError(503,'Stock gifts are unavailable.')
  if(!owner)throw new GiftError(401,'Sign in to continue.')
  await reconcile(owner,ip)
  const {entries,claimDays,maxRecipients,pendingFunding}=await d.funding.history(owner)
  const received=await d.funding.received(owner)
  const issued=await d.codes.existing([...entries.map(r=>r.pool),...received])
  return {claimDays,maxRecipients,pendingFunding,received:received.flatMap(pool=>issued.get(pool)?.code??[]),sent:entries.flatMap(r=>{
   const grant=issued.get(r.pool)
   return grant?[{...r,...grant}]:r.closed?[{...r,code:'',link:''}]:[]
  })}
 }
 async function recoverBatch(owner:string,ip:string,id:string){
  if(!d.funding)throw new GiftError(503,'Stock gifts are unavailable.')
  const result=await d.funding.status(owner,id)
  if(result.status!=='confirmed'||!result.records)return result
  const existing=await d.codes.existing(result.records.map(r=>r.pool))
  const missing=result.records.filter(r=>!existing.has(r.pool)&&r.expiry>d.codes.time()&&r.claimedCount<r.limit)
  if(missing.length){
   const grants=await d.codes.issueBatch(owner,ip,missing.map(r=>r.pool))
   missing.forEach((r,i)=>existing.set(r.pool,grants[i]))
  }
  const records=result.records.map(r=>{
   const grant=existing.get(r.pool)
   if(grant)return {...r,...grant}
   if(r.expiry<=d.codes.time()||r.claimedCount===r.limit)return {...r,closed:true}
   throw new GiftError(503,'Gift code unavailable.')
  })
  await d.funding.finishRecovery?.(owner,id)
  return {...result,records}
 }
 return {returnShares,reconcile,refunds:d.refunds,recoverBatch,history,open,drain,progress:d.funding?.progress,issue:d.codes.issue,resolve:d.codes.resolve,authorize,fund,review:d.funding?.review,status:d.funding?.status}
}

// Supply only verified infrastructure from the deployment composition root.
export async function circleCodeRoutes(config:Pick<Services,'refunds'|'codes'|'escrow'|'verifyDeployment'|'simulate'|'funding'>){
 const {circleLinkKey,readCircleLink}=await import('../../privy-circle-link.js')
 const {createCircleGasStationEvmChallenge}=await import('../../circle-solana-email.js')
 const {consumePocketPaymentApproval}=await import('../payment-security.js')
 return baseStockCodeRoutes({...config,issue:createCircleGasStationEvmChallenge,consume:consumePocketPaymentApproval,
  async wallet(owner){
   const link=await readCircleLink(circleLinkKey(owner,'base','payment'))
   if(!link||link.privyUserId!==owner||link.chain!=='base'||link.purpose!=='payment'||link.circleBlockchain!=='BASE'||
      !link.circleWalletId||!link.circleWalletAddress)throw new GiftError(409,'Reconnect your Pocket wallet.')
   return {id:link.circleWalletId,address:link.circleWalletAddress}
  }
 })
}
