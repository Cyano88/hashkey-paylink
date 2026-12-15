import {stockDeliveryKey,stockFundingStatus} from '../lib/pocketStockFunding'
import {readCircleEvmBridgeChallenge} from '../../lib/circleEvmEmailWallet'
import {cacheConfirmedPocketActivity} from '../lib/pocketActivityCache'
import {pocketSwapResultActivity} from '../lib/pocketSwapResultActivity'
import {crossBridgeAwaitsApproval} from '../lib/pocketCrossBridgeApproval'
import {refreshPocketData} from '../lib/pocketRefresh'
import {pocketBridgeRecoveryRoute} from '../lib/pocketBridgeOperation'
import {useEffect,useRef} from 'react'
import {activePocketEvmSession,connectFreshEvmSession} from '../controllers/usePocketWalletController'
import {pocketOperationExecuting,migratePocketOperations,readPocketOperations,trackPocketOperation,POCKET_OPERATION_BALANCES_CHANGED,POCKET_OPERATIONS_UPDATED} from '../lib/pocketOperationRecovery'
import {pocketApiUrl} from '../lib/pocketRoutes'
import {prefetchPocketActivity} from './usePocketActivity'
import {sponsoredTransferRequest} from '../api/pocketSponsoredTransfer'
import {SponsoredTransferNotSubmitted} from '../lib/pocketSponsoredRequest'
import {PocketRecoverySchedule} from '../lib/pocketRecoverySchedule'
import {refreshPocketWalletSnapshot} from './usePocketWallets'

/** Read saved operations globally. This worker never opens wallet approval. */
export default function usePocketOperationRecovery(input:{authenticated:boolean;email:string;getAccessToken():Promise<string|null>}) {
 const latest=useRef(input);latest.current=input
 useEffect(()=>{
  if(!input.authenticated||!input.email)return
   const owner=input.email;let disposed=false,running=false,nextCheckAt=0
   const schedule=new PocketRecoverySchedule()
  const valid=()=>!disposed&&latest.current.email===owner&&latest.current.authenticated
  let refreshVersion=0,refreshTimer:number|undefined,refreshDue=false
  const refreshHoldings=async()=>{
   if(!valid()||document.hidden){refreshDue=true;return}
   refreshDue=false
   const version=++refreshVersion
   window.clearTimeout(refreshTimer)
   const read=()=>Promise.allSettled([refreshPocketWalletSnapshot({email:owner,getAccessToken:latest.current.getAccessToken}),refreshPocketData()])
   await read()
   // A read already in progress when settlement arrived may predate the transfer.
   if(valid()&&version===refreshVersion)refreshTimer=window.setTimeout(()=>{
    if(document.hidden)refreshDue=true
    else if(valid())void read()
   },4000)
  }
  const onBalanceChange=(event:Event)=>{if((event as CustomEvent<string>).detail===owner.trim().toLowerCase())void refreshHoldings()}
  window.addEventListener(POCKET_OPERATION_BALANCES_CHANGED,onBalanceChange)
  const nextProof=new Map<string,number>()
  let checkingProof=false,scanAfter=0
  const checkStock=async()=>{
   if(checkingProof||!valid()||document.hidden||Date.now()<scanAfter)return
   scanAfter=Date.now()+6000
   checkingProof=true
   try{
    const record=readPocketOperations(owner).find(r=>r.kind==='bridge'&&r.state==='processing'&&r.pending.stockFunding&&
      r.pending.deliveryConfirmed!==true&&Date.now()-r.createdAt<86400000&&
      (nextProof.get(r.id)||0)<=Date.now()&&stockDeliveryKey(r.pending)&&stockFundingStatus(r.pending,r.state)==='processing')
    if(!record)return
    nextProof.set(record.id,Date.now()+(Date.now()-record.createdAt<600000?30000:300000))
    const {verifyStockDelivery}=await import('../lib/pocketStockDelivery')
    const proof=await verifyStockDelivery(record)
    if(!valid()||!proof)return
    const current=readPocketOperations(owner).find(r=>r.id===record.id)
    if(current?.state!=='processing'||current.pending.quoteToken!==record.pending.quoteToken||stockDeliveryKey(current.pending)!==proof)return
    trackPocketOperation(owner,'bridge',{...current.pending,stockDeliveryProof:proof},current.state)
   }catch{/* Keep checking through provider recovery when RPC evidence is incomplete. */}
   finally{checkingProof=false}
  }
  const check=async()=>{
   void checkStock()
   if(running||!valid()||document.visibilityState==='hidden'||Date.now()<nextCheckAt)return
   running=true
   try{
    migratePocketOperations(owner)
    const due=readPocketOperations(owner).filter(r=>(!['completed','refunded'].includes(r.state)||(r.state==='completed'&&r.kind==='bridge'&&r.pending.quote.purpose==='cash'&&r.pending.quote.asset==='USDT'&&['bsc','xlayer'].includes(r.pending.quote.source)&&!r.pending.cashReceivedAmount))&&(r.state!=='failed'||(r.kind==='swap'&&!r.pending.txHash))&&!pocketOperationExecuting(owner,r.pending.quote.id)&&schedule.ready(r.id,Date.now(),r.state+':'+(r.pending.txHash||'')+':'+(r.pending.destinationTxHash||''))).sort((a,b)=>b.createdAt-a.createdAt)
    if(!due.length)return
    const token=await latest.current.getAccessToken();if(!token||!valid())return
    let changed=false
    const recover=async(record:(typeof due)[number])=>{
     if(!valid())return
     if(pocketOperationExecuting(owner,record.pending.quote.id))return
     if(!schedule.ready(record.id,Date.now(),record.state+':'+(record.pending.txHash||'')+':'+(record.pending.destinationTxHash||'')))return
     try{
      const p=record.pending,network=record.kind==='bridge'?p.quote.source:p.quote.network||'arc'
      const nativeSwap=record.kind==='swap'&&['base','ethereum','polygon','arbitrum','solana'].includes(network)
      const route=record.kind==='bridge'?pocketBridgeRecoveryRoute(p.quote):{kind:'api' as const,path:nativeSwap?(network==='solana'?'/api/pocket/native-solana-swap':'/api/pocket/native-evm-swap'):'/api/pocket/arc-swap'}
      if(route.kind==='sponsored'){
       try{
        const result=await sponsoredTransferRequest({action:'status',wallet:p.quote.walletAddress,attemptId:p.quote.id},latest.current.getAccessToken) as any
        if(!valid())return
        const b=result.bridge||{},state=b.status==='completed'?'completed':b.status==='failed'?'failed':b.status==='refunded'?'refunded':b.status==='needs_attention'?'needs_review':'processing'
        schedule.success(record.id,state+':'+(result.hash||'')+':'+(b.destinationTxHash||''),false,Date.now(),Date.now()-record.createdAt<120_000,true)
        if(trackPocketOperation(owner,'bridge',{...p,sourceConfirmed:b.sourceConfirmed===true,...(b.status==='completed'&&typeof b.cashReceivedAmount==='string'?{cashReceivedAmount:b.cashReceivedAmount}:{}),...(result.hash?{txHash:result.hash}:{}),...(b.destinationTxHash?{destinationTxHash:b.destinationTxHash}:{}),...(b.status==='refunded'?{refundAsset:b.refundAsset,refundAmount:b.refundAmount,refundNetwork:b.refundNetwork,refundTxHash:b.destinationTxHash}:{})},state))changed=true
       }catch(error){schedule.failure(record.id);if(valid()&&error instanceof SponsoredTransferNotSubmitted){trackPocketOperation(owner,'bridge',p,'not_submitted');changed=true}}
       return
      }
      const address=p.walletAddress||p.quote.walletAddress
      // A known transaction hash can be checked without restoring wallet authentication.
      const circleCash=record.kind==='bridge'&&p.quote.rail==='cross'&&p.quote.purpose==='cash'&&p.quote.execution==='circle'&&network!=='solana'
      const session=network==='solana'||network==='bsc'||network==='xlayer'||!address||p.txHash?null:activePocketEvmSession(owner,network,address)??(p.quote.rail==='cross'&&!circleCash?null:await connectFreshEvmSession(owner,network,address,latest.current.getAccessToken).catch(()=>null))
      if(!valid())return
      const response=await fetch(pocketApiUrl(route.path),{method:'POST',headers:{authorization:'Bearer '+token,'content-type':'application/json'},body:JSON.stringify({action:!nativeSwap&&network==='solana'&&p.signedTransaction&&!p.txHash?(p.quote.rail==='cross'?'signed':'submit'):'status',...(!nativeSwap&&network==='solana'&&p.signedTransaction&&!p.txHash?(p.quote.rail==='cross'?{signedTransaction:p.signedTransaction}:{transaction:p.signedTransaction}):{}),quoteToken:p.quoteToken,txHash:p.txHash,...(session?{circleUserToken:session.userToken}:{})}),signal:AbortSignal.timeout(30000)})
      if(response.status===429){nextCheckAt=Math.max(nextCheckAt,Date.now()+Math.max(10,Number(response.headers.get('Retry-After'))||60)*1000);return}
      let result=await response.json();if(!valid())return
      if(!response.ok||!result.ok){schedule.failure(record.id);return}
      // A prepared Privy cash quote has no dispatch claim. The server's atomic
      // cancellation preserves a transfer that another client already submitted.
      if(record.kind==='bridge'&&p.quote.rail==='cross'&&p.quote.purpose==='cash'&&p.quote.execution==='privy'&&
        result.status==='prepared'&&result.quote?.id===p.quote.id&&result.quote.expiresAt<=Date.now()&&
        !p.txHash&&!p.destinationTxHash&&!result.txHash&&!result.destinationTxHash&&!pocketOperationExecuting(owner,p.quote.id)){
       const cancelled=await fetch(pocketApiUrl(route.path),{method:'POST',headers:{authorization:'Bearer '+token,'content-type':'application/json'},body:JSON.stringify({action:'cancel',quoteToken:p.quoteToken}),signal:AbortSignal.timeout(30000)})
       if(!valid())return
       const resolved=await cancelled.json()
       if(!valid())return
       if(!cancelled.ok||!resolved.ok||resolved.quote?.id!==p.quote.id){schedule.failure(record.id);return}
       result=resolved
      }
      const challengeId=result.challengeId||p.challengeId
      let needsApproval=false
      if(circleCash&&session&&challengeId&&!p.approvalCompleted&&!p.txHash&&!result.txHash&&['pending','submitting'].includes(result.status)){
       const proof=await readCircleEvmBridgeChallenge(session,challengeId)
       if(!valid())return
       needsApproval=proof.awaitingApproval===true&&!proof.transactionId
      }
      const state=needsApproval?'awaiting_approval':['cancelled','not_submitted'].includes(result.status)?result.status as 'cancelled'|'not_submitted':result.status==='completed'?'completed':result.status==='failed'||(result.status==='not_submitted'&&result.reason==='approval_expired')?'failed':result.status==='refunded'?'refunded':result.status==='awaiting_approval'||crossBridgeAwaitsApproval(p,result)?'awaiting_approval':result.status==='not_submitted'||result.status==='needs_attention'||result.status==='needs_review'||result.status==='prepared'?'needs_review':'processing'
      const next={...p,...(p.quote.walletGas&&typeof result.paidNativeFee==='string'?{paidNativeFee:result.paidNativeFee}:{}),circleApprovalPending:needsApproval,sourceConfirmed:result.sourceConfirmed===true,preparationOnly:p.quote.rail==='cross'&&result.status==='prepared'&&!result.txHash&&!p.txHash&&!p.approvalCompleted,deliveryObserved:p.quote.rail==='cross'&&result.deliveryObserved===true&&typeof result.destinationTxHash==='string',deliveryConfirmed:p.quote.rail==='cross'&&result.deliveryConfirmed===true&&typeof result.destinationTxHash==='string',...(result.status==='completed'&&typeof result.cashReceivedAmount==='string'?{cashReceivedAmount:result.cashReceivedAmount}:{}),requiresWalletSession:result.requiresWalletSession===true||(!session&&!p.txHash&&network!=='solana'&&network!=='bsc'),...(result.status==='completed'&&result.settlement?{settlement:result.settlement}:{}),...((result.status==='completed'||p.quote.rail==='cross'&&!!result.destinationTxHash&&(result.deliveryObserved===true||result.deliveryConfirmed===true))&&typeof result.amountOut==='string'?{amountOut:result.amountOut}:{}),...(result.status==='refunded'?{refundAsset:result.refundAsset,refundAmount:result.refundAmount,refundNetwork:result.refundNetwork,refundTxHash:result.refundTxHash}:{}),...(result.challengeId?{challengeId:result.challengeId}:{}),...(result.txHash?{txHash:result.txHash}:{}),...(result.destinationTxHash?{destinationTxHash:result.destinationTxHash}:{})}
      if(nativeSwap&&(state==='completed'||state==='failed')&&next.txHash){
       const q=p.quote
       cacheConfirmedPocketActivity(owner,pocketSwapResultActivity({network,id:q.id,wallet:q.walletAddress,from:q.tokenIn.symbol,to:q.tokenOut.symbol,amount:q.amount,amountOut:result.amountOut,txHash:next.txHash,status:state,fee:result.fee,feeAsset:result.feeAsset,createdAt:p.startedAt||record.createdAt}))
       const key='pocket:native-swap:'+owner+':'+network
       if(JSON.parse(localStorage.getItem(key)||'null')?.quoteToken===p.quoteToken)localStorage.removeItem(key)
      }
      schedule.success(record.id,state+':'+(next.txHash||'')+':'+(next.destinationTxHash||''),state==='awaiting_approval'||state==='cancelled'||state==='not_submitted',Date.now(),Date.now()-record.createdAt<120_000,true)
      if(trackPocketOperation(owner,record.kind,next,state))changed=true
     }catch{schedule.failure(record.id)/* An unreachable provider is not proof that a payment failed. */}
    }
    await Promise.all(Array.from({length:Math.min(3,due.length)},async()=>{while(due.length&&valid()&&Date.now()>=nextCheckAt){const record=due.shift();if(record)await recover(record)}}))
    if(changed&&valid())void prefetchPocketActivity({fresh:true,isCurrent:valid,email:owner,getAccessToken:latest.current.getAccessToken}).catch(()=>{})
   }catch{/* Retain records when authentication or storage is temporarily unavailable. */}finally{running=false}
  }
  void check();const timer=window.setInterval(check,2000)
  const visible=()=>{if(document.visibilityState==='visible')void check()}
  const resume=()=>{if(document.visibilityState==='visible'){schedule.resume();if(refreshDue)void refreshHoldings();void check()}}
  window.addEventListener('online',resume);window.addEventListener('focus',resume);document.addEventListener('visibilitychange',resume);window.addEventListener(POCKET_OPERATIONS_UPDATED,visible)
  return()=>{disposed=true;window.clearTimeout(refreshTimer);window.removeEventListener(POCKET_OPERATION_BALANCES_CHANGED,onBalanceChange);clearInterval(timer);window.removeEventListener('online',resume);window.removeEventListener('focus',resume);document.removeEventListener('visibilitychange',resume);window.removeEventListener(POCKET_OPERATIONS_UPDATED,visible)}
 },[input.authenticated,input.email])
}
