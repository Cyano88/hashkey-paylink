import {StockCashEntry} from './PocketCashEntrySheet'
import {stockFundingStatus} from '../lib/pocketStockFunding'
import PocketStockFundingResult from './PocketStockFundingResult'
import {pocketCashDelivery} from '../lib/pocketCashDelivery'
import {confirmingCashTopUp} from '../lib/pocketCashTopUpStatus'
import {pocketBridgeResultPresentation} from '../lib/pocketBridgeResultPresentation'
import {formatPocketAssetAmount} from '../lib/pocketAmountDisplay'
import {pocketBridgeOperationAssets,pocketBridgeReceived} from '../lib/pocketBridgeOperation'
import {SwapEntryContext} from './PocketSwapPicker'
import {useContext,useEffect,useLayoutEffect,useState,useRef} from 'react'
import {type PocketBridgeTracking} from './PocketBridgeTrackingContext'
import PocketCashFundingDetails from './PocketCashFundingDetails'
import PocketSwapConfirmationSheet from './PocketSwapConfirmationSheet'
import PocketSlideAction from './PocketSlideAction'
import PocketExchangeProgressSheet from './PocketExchangeProgressSheet'
import {readPocketBridgeTransfers,POCKET_BRIDGES_UPDATED} from '../lib/pocketPendingBridge'
import {mergePocketOperations,readPocketOperations,POCKET_OPERATIONS_UPDATED} from '../lib/pocketOperationRecovery'
import {pocketBridgeConfirmationMessage,pocketBridgeNetworkLabel} from '../lib/pocketBridgeNetworks'
import type {PocketActivityRow} from '../models/pocketActivity'

export type ActivePocketBridge={owner:string;asset:string;destinationAsset?:string;selectionKey?:string;id:string;rail?:'xlayer'|'bsc'|'cross'}

/** Only the bridge started in this mounted flow opens a sheet. The journal survives dismissal. */
export default function PocketBridgeProgressSheet({active,onDone,onProgress,onResumeApproval,dismissed=false,cashFunding=false}:{onResumeApproval?():Promise<void>;cashFunding?:boolean;active:ActivePocketBridge;onDone():void;onProgress?(value:PocketBridgeTracking):void;dismissed?:boolean}){
 const stock=useContext(StockCashEntry)
 const [,update]=useState(0)
 const started=useRef(Date.now())
 const [resuming,setResuming]=useState(false),[approvalError,setApprovalError]=useState('')
 useEffect(()=>{
  const refresh=()=>update(n=>n+1)
  window.addEventListener(POCKET_BRIDGES_UPDATED,refresh)
  window.addEventListener(POCKET_OPERATIONS_UPDATED,refresh)
  window.addEventListener('storage',refresh)
  const timer=setInterval(refresh,1000)
  return()=>{clearInterval(timer);window.removeEventListener(POCKET_BRIDGES_UPDATED,refresh);window.removeEventListener(POCKET_OPERATIONS_UPDATED,refresh);window.removeEventListener('storage',refresh)}
 },[])
 let stockEvidence:{txHash?:string;destinationTxHash?:string;refundTxHash?:string}|undefined
 let receiptRow:PocketActivityRow|undefined
 let circleApprovalPending=false,earlierTransferPending=false,insufficientFunds=false,feeLimitReached=false
 let paidAmount='',cashCredit:string|undefined
 let received:string|undefined,destinationAsset=active.destinationAsset||active.asset
 let preparingApproval=false,sourceConfirmed=false,deliveryConfirmed=false,deliveryObserved=false
 let status='processing',amount='',source='',destination='',txHash='',refundAmount='',refundAsset='',refundNetwork=''
 let quote:PocketBridgeTracking['quote']
 let createdAt=started.current,cash=cashFunding,approvalCompleted=false,requiresWalletSession=false,cancelled=false,verifiedAwaitingApproval=false
 try{
  if(active.asset==='USDC'&&!active.rail){
   const record=readPocketBridgeTransfers(active.owner,localStorage).find(r=>r.id===active.id)
   if(record){sourceConfirmed=record.sourceConfirmed===true;cancelled=!!record.approvalCancelled;verifiedAwaitingApproval=record.awaitingApproval===true;quote=record.review;cash=record.purpose==='cash'&&record.destination==='base';createdAt=record.createdAt;status=record.progress||'processing';amount=record.amount;paidAmount=record.amount;source=record.source;destination=record.destination;txHash=record.destinationTxHash||record.txHash||''}
  }else{
   const record=readPocketOperations(active.owner).find(r=>r.kind==='bridge'&&r.pending.quote.id===active.id)
   if(record){circleApprovalPending=record.pending.circleApprovalPending===true;preparingApproval=record.pending.preparingApproval===true;sourceConfirmed=record.pending.sourceConfirmed===true;deliveryObserved=record.pending.quote.rail==='cross'&&record.pending.deliveryObserved===true&&!!record.pending.destinationTxHash;deliveryConfirmed=record.pending.quote.rail==='cross'&&record.pending.deliveryConfirmed===true&&!!record.pending.destinationTxHash;receiptRow=mergePocketOperations([],[record])[0];const assets=pocketBridgeOperationAssets(record.pending.quote);if(assets.source!==active.asset||active.destinationAsset&&assets.destination!==active.destinationAsset||active.selectionKey&&record.pending.quote.selectionKey!==active.selectionKey)throw Error('Bridge route changed.');destinationAsset=assets.destination;received=pocketBridgeReceived(record.pending,record.state);cash=cashFunding||record.pending.quote.purpose==='cash'&&record.pending.quote.destination==='base';quote=record.pending.quote;approvalCompleted=!!record.pending.approvalCompleted;requiresWalletSession=!!record.pending.requiresWalletSession;createdAt=record.createdAt;status=pocketCashDelivery(record.pending.quote,record.pending,record.state)?'completed':record.state;if(status==='completed'&&cash)received=pocketBridgeReceived(record.pending,status);earlierTransferPending=record.pending.submissionErrorCode==='previous_bridge_pending';insufficientFunds=record.pending.submissionErrorCode==='insufficient_balance';feeLimitReached=record.pending.submissionErrorCode==='pocket_fee_limit'||record.pending.submissionError==='Network fees are high. Try this route again shortly.';amount=record.pending.quote.amount;paidAmount=amount;source=record.pending.quote.source;destination=record.pending.quote.destination;txHash=record.pending.destinationTxHash||record.pending.txHash||'';refundAmount=record.pending.refundAmount||'';refundAsset=record.pending.refundAsset||'';refundNetwork=record.pending.refundNetwork||'';if(cash&&status==='completed'){cashCredit=record.pending.cashReceivedAmount||(active.rail==='cross'&&destinationAsset==='USDC'?received:undefined);amount=cashCredit||''}
    if(stock){
     stockEvidence=record.pending
     status=stockFundingStatus(record.pending,record.state)
     received=pocketBridgeReceived(record.pending,status)
    }
   }
  }
 }catch{/* Missing local data must not claim success or failure. Activity retains server recovery. */}
 if(stock&&(!stockEvidence||active.rail!=='cross')){status='processing';received=''}
 const notSent=(status==='cancelled'||status==='not_submitted')&&!txHash&&!approvalCompleted
 const refunded=status==='refunded'
 const state=status==='completed'?'successful':refunded?'reversed':status==='failed'||notSent?'failed':'pending'
 const label=notSent?(cash?'Top-up not sent':'Bridge not sent'):cash?(state==='successful'?'Added to cash balance':state==='reversed'?'Cash funding refunded':state==='failed'?'Cash funding failed':confirmingCashTopUp):(state==='successful'?'Bridge successful':state==='reversed'?'Bridge refunded':state==='failed'?'Bridge failed':'Bridge pending')
 const awaitingApproval=!approvalCompleted&&!txHash&&(active.asset==='USDC'&&!active.rail?verifiedAwaitingApproval:['needs_attention','awaiting_approval'].includes(status))
 const progressMessage=state==='pending'&&txHash&&!deliveryObserved&&!deliveryConfirmed?pocketBridgeConfirmationMessage(destination||''):undefined
 // A tracked cross bridge has entered dispatch; wallet/network work is bridging, not quote preparation.
 const dispatchingCross=active.rail==='cross'&&status==='processing'&&!awaitingApproval&&!preparingApproval
 const convert=useContext(SwapEntryContext)
 const progressLabel=awaitingApproval?(cash?'Confirm top-up':convert?'Confirm conversion':'Confirm bridge'):cash?confirmingCashTopUp:txHash||approvalCompleted||dispatchingCross?(convert?'Converting':'Bridging'):(convert?'Confirming conversion':'Preparing bridge')
 // Dismissing a dispatched request is not cancelling it. An uncertain cross
 // bridge remains in recovery even before the provider returns a hash.
 const submitted=Boolean(txHash||approvalCompleted||dispatchingCross)
 const handoffSuccess=!stock&&!cash&&pocketBridgeResultPresentation({state:status,txHash,sourceConfirmed,deliveryObserved,deliveryConfirmed}).handoffSuccess
 const retryAvailable=state==='pending'&&(awaitingApproval||!txHash&&(requiresWalletSession||!approvalCompleted&&status==='needs_review'))
 const waitingStock=stock&&state==='pending'&&!retryAvailable&&!preparingApproval&&!circleApprovalPending&&Date.now()-started.current>=15000
 const progressScreen=handoffSuccess||waitingStock
 useLayoutEffect(()=>{onProgress?.({progressScreen,submitted,message:progressMessage,asset:active.asset,destinationAsset,selectionKey:active.selectionKey,quote,cashFunding:cash,awaitingApproval,requiresWalletSession,label:progressLabel,amount,source,destination,retryAvailable,finished:state!=='pending'||handoffSuccess})},[onProgress,progressScreen,submitted,handoffSuccess,progressMessage,active.asset,active.selectionKey,destinationAsset,quote?.receive,quote?.fee,quote?.providerFee,quote?.providerFeeUsd,quote?.nativeFee,quote?.total,quote?.minimumReceive,quote?.expiresAt,cash,awaitingApproval,requiresWalletSession,progressLabel,amount,source,destination,retryAvailable,state])
 useEffect(()=>{if(cancelled)onDone()},[cancelled,onDone])
 if(cancelled)return null
 if(dismissed)return null
 if(cashFunding&&circleApprovalPending&&awaitingApproval&&state==='pending'&&quote){
  const expired=Number(quote.expiresAt)<=Date.now()
  const resume=async()=>{
   if(!onResumeApproval||expired||resuming)return
   setResuming(true);setApprovalError('')
   try{await onResumeApproval()}catch(e){setApprovalError((e as Error).message||'Wallet approval could not be opened.')}
   finally{setResuming(false)}
  }
  return <PocketSwapConfirmationSheet title="Confirm top-up" busy={resuming} onClose={onDone}>
   <PocketCashFundingDetails quote={quote} network={source} asset={active.asset} amount={paidAmount}/>
   <p role="status" className="text-center text-sm text-gray-500">{expired?'The price expired before wallet approval.':approvalError||'Wallet approval is needed.'}</p>
   <div className="pocket-bank-progress">{expired||!onResumeApproval?<button className="pocket-cta-primary w-full" onClick={onDone}>Done</button>:<PocketSlideAction disabled={resuming} approvalRequired={false} onPrepare={async()=>{}} status={resuming?'pending':'idle'} onConfirm={()=>void resume()} labels={{idle:'Confirm top-up',pending:'Opening wallet'}}/>}</div>
  </PocketSwapConfirmationSheet>
 }
 if(stock&&(state!=='pending'||waitingStock))return <PocketStockFundingResult key={active.id+state} state={state} notSent={notSent}
   amount={paidAmount} asset={active.asset} source={source} received={received} createdAt={stockEvidence?createdAt:0}
   fee={quote?.combinedFee??quote?.fee} reference={active.id} transaction={refunded?stockEvidence?.refundTxHash:stockEvidence?.destinationTxHash||stockEvidence?.txHash}
   refundAmount={refundAmount} refundAsset={refundAsset} refundNetwork={refundNetwork}
   reason={insufficientFunds?'Insufficient balance to cover the amount and fee.':earlierTransferPending?'Check your earlier transfer in Activity.':feeLimitReached?'Network fees are high. Try again later.':undefined}
   onDone={onDone}/>
 const extendedWait=Date.now()-started.current>=15000
 if(cashFunding&&active.rail==='cross'&&state==='pending')return <PocketSwapConfirmationSheet title="Confirm top-up" busy={!extendedWait} onClose={onDone}>
  {quote&&<PocketCashFundingDetails quote={quote} network={source} asset={active.asset} amount={paidAmount}/>}
  {extendedWait?<><p role="status" className="text-center text-sm text-gray-500">{txHash?'Waiting for delivery.':'Checking your top-up.'} Follow progress in Activity.</p><button type="button" className="pocket-cta-primary w-full" onClick={onDone}>Close</button></>:<div className="pocket-bank-progress"><PocketSlideAction approvalRequired={false} status="pending" disabled onPrepare={async()=>{}} onConfirm={()=>{}} labels={{pending:confirmingCashTopUp}}/></div>}
 </PocketSwapConfirmationSheet>
 if(state==='pending'&&!handoffSuccess||cash&&active.rail!=='cross'&&active.asset==='USDT'&&state==='successful')return null
 const rows:Array<[string,string]>=notSent?[['Status','Not sent'],['Funds',cash?'No top-up was submitted':'No bridge transfer was submitted']]:[]
 if(notSent&&insufficientFunds)rows.push(['Reason','The available balance could not cover the amount and fee.'])
 if(notSent&&earlierTransferPending)rows.push(['Reason','An earlier transfer is still being verified.'])
 if(notSent&&feeLimitReached)rows.push(['Reason','Network fees are high. Try this route again shortly.'])
 if(source)rows.push(['From',pocketBridgeNetworkLabel(source)])
 if(destination)rows.push(['To',pocketBridgeNetworkLabel(destination)])
 if(refunded&&refundAmount&&refundAsset){rows.push(['Original amount',amount+' '+active.asset],['Refund received',refundAmount+' '+refundAsset]);if(refundNetwork)rows.push(['Refund network',pocketBridgeNetworkLabel(refundNetwork)])}
 if(status==='completed'&&received)rows.push(['Paid with',paidAmount+' '+active.asset],['Received',received+' '+destinationAsset])
 if(txHash)rows.push(['Transaction',txHash])
 const activityRow:PocketActivityRow|undefined=cash?{...receiptRow,eventId:'pocket-bridge:'+active.id,txHash,chain:source,payer:'Pocket wallet',memo:'Cash funding',amount:paidAmount,assetSymbol:active.asset,cashFunding:true,destinationAsset,cashReceivedAmount:cashCredit,providerReference:active.id,ts:createdAt,source:'wallet-bridge',settlementType:'wallet_bridge',paycrestStatus:notSent?'not_submitted':state==='successful'?'completed':state==='failed'?'failed':'processing',activityLabel:'Cash funding',destination:'base',direction:'out'}:receiptRow
 return <PocketExchangeProgressSheet key={active.owner+':'+active.id} activityRow={activityRow} title={cash?'Cash balance':active.asset+' bridge'} handedOff={handoffSuccess} state={handoffSuccess?'successful':state} statusLabel={handoffSuccess?'Bridge successful':progressScreen&&state==='pending'?'Bridging':label} amount={!cash&&refunded&&refundAmount&&refundAsset?formatPocketAssetAmount(refundAmount,refundAsset)+' '+refundAsset:amount?formatPocketAssetAmount(amount,cash&&state==='successful'?'USD':active.asset)+' '+(cash&&state==='successful'?'USD':active.asset):undefined} detailsRows={rows} onDone={onDone}/>
}
