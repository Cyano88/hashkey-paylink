import PocketSendPicker from '../components/PocketSendPicker'
import {useDigitalRecipient,SendAvailable,SendError,sendPresets} from '../components/PocketDigitalRecipient'
import type {AssetRequestPayment} from './PocketAssetRequestPayment'
import usePocketSendKeypad from '../hooks/usePocketSendKeypad'
import {pocketBaseEurcEnabled} from '../lib/pocketEurcRelease'
import {isPocketApprovalCancelled} from '../lib/pocketApprovalCancelled'
import usePocketEurcBalances from '../hooks/usePocketEurcBalances'
import {PocketSendBalance,PocketSendAddress,PocketSendAmount} from '../components/PocketSendFormParts'
import PocketAssetFiatValue from '../components/PocketAssetFiatValue'
import PocketAmountShimmer from '../components/PocketAmountShimmer'
import {formatPocketAssetAmount} from '../lib/pocketAmountDisplay'
import {pocketActivityReceipt} from '../lib/pocketReceipt'
import type {NativeSolanaQuote} from '../../../api/pocket/native-solana-send-quote'
import {executeCircleNativeSolanaChallenge,type SolanaEmailSession} from '../../lib/circleSolanaEmailWallet'
import {useCallback,useEffect,useRef,useState,type ReactNode} from 'react'
import {useNavigate,useSearchParams} from 'react-router-dom'
import {formatUnits,parseUnits} from 'viem'
import type {NativeSendQuote} from '../../../api/pocket/native-send-quote'
import {executeCircleEvmEmailChallenge,type CircleEvmEmailSession} from '../../lib/circleEvmEmailWallet'
import PocketRouteShell from '../components/PocketRouteShell'
import PocketFlowHeader from '../components/PocketFlowHeader'
import PocketAmountKeypad,{pocketAmountKeyDown} from '../components/PocketAmountKeypad'
import PocketBottomSheet from '../components/PocketBottomSheet'
import PocketConfirmationDetails from '../components/PocketConfirmationDetails'
import PocketSlideAction from '../components/PocketSlideAction'
import PocketTransactionSheet from '../components/PocketTransactionSheet'
import usePocketIdentity from '../hooks/usePocketIdentity'
import usePocketWallets from '../hooks/usePocketWallets'
import usePocketNativeBalances from '../hooks/usePocketNativeBalances'
import usePocketWalletController from '../controllers/usePocketWalletController'
import {takePocketPaymentApproval} from '../lib/pocketPaymentApproval'
import {POCKET_BASE_PATH,POCKET_ROUTES,pocketApiUrl} from '../lib/pocketRoutes'

type Network='ethereum'|'base'|'arbitrum'|'polygon'|'solana'
type Session=CircleEvmEmailSession|SolanaEmailSession
type Prepared={quote:NativeSendQuote|NativeSolanaQuote;quoteToken:string;challengeId?:string;sufficientBalance?:boolean;balanceError?:string}
const labels={solana:'Solana',ethereum:'Ethereum',base:'Base',arbitrum:'Arbitrum',polygon:'Polygon'}
export default function PocketNativeSendPage({payment}:{payment?:AssetRequestPayment}={}){
 const navigate=useNavigate(),[params]=useSearchParams()
 const identity=usePocketIdentity(),wallets=usePocketWallets(identity)
 const [busy,setBusy]=useState(false)
 const requestedAsset=payment?.request.asset||params.get('asset'),requestedNetwork=payment?.request.network||params.get('network')
 const network=(requestedAsset==='EURC'?'base':requestedAsset==='SOL'?'solana':requestedAsset==='POL'?'polygon':['ethereum','base','arbitrum'].includes(requestedNetwork||'')?requestedNetwork:'base') as Network
 const symbol=requestedAsset==='EURC'?'EURC':network==='solana'?'SOL':network==='polygon'?'POL':'ETH'
 const onWalletReady=useCallback((n:any,w:any)=>wallets.setWallets(current=>({...current,[n]:w})),[wallets.setWallets])
 const controller=usePocketWalletController({...identity,onWalletReady})
 const balances=usePocketNativeBalances({owner:identity.email,getAccessToken:identity.getAccessToken,wallets:wallets.wallets})
 const eurc=usePocketEurcBalances({owner:identity.email,getAccessToken:identity.getAccessToken,wallets:wallets.wallets,enabled:symbol==='EURC'})
 const display=symbol==='EURC'?eurc:balances
 const row=display.rows.find(r=>r.network===network)
 return <PocketRouteShell active="home" fixedPage refreshEnabled={false} navigationDisabled={busy} onSelect={()=>navigate(POCKET_BASE_PATH+POCKET_ROUTES.home)}>
  <PocketFlowHeader centered title={payment?'Pay request':'Send '+symbol} onBack={()=>{if(!busy)navigate(POCKET_BASE_PATH+POCKET_ROUTES.transfer)}}/>
  <NativeSendForm payment={payment} selectors={<PocketSendPicker asset={symbol} network={network} disabled={busy||!!payment}/>} key={identity.email+':'+network+':'+symbol} owner={identity.email} network={network} symbol={symbol} balance={row?.status==='ok'?row.quantity:null} balanceUsd={row?.valueUsd??null} valuationLoading={display.busy} balanceUnavailable={display.unavailable&&!display.busy&&row?.quantity==null} getAccessToken={identity.getAccessToken} getSession={async()=>{const wallet=await controller.ensureWallet(network);if(!wallet)throw Error('Reconnect your wallet to continue.');return network==='solana'?controller.getSolanaSession(wallet.address):controller.getEvmSession(network,wallet.address)}} onBusy={setBusy} refresh={display.refresh}/>
 </PocketRouteShell>
}
export function NativeSendForm(p:{payment?:AssetRequestPayment;selectors?:ReactNode;owner:string;network:Network;symbol:'ETH'|'POL'|'SOL'|'EURC';balance:number|null;balanceUsd?:number|null;valuationLoading?:boolean;balanceUnavailable?:boolean;getAccessToken():Promise<string|null>;getSession():Promise<Session>;onBusy(b:boolean):void;refresh():Promise<unknown>}){
 const sendKeypad=usePocketSendKeypad()
 const [resultHash,setResultHash]=useState('')
 const [reviewNotice,setReviewNotice]=useState(''),[approvalBusy,setApprovalBusy]=useState(false)
 const [amount,setAmount]=useState(p.payment?.request.amount||''),[recipient,setRecipient]=useState(p.payment?.request.recipientAddress||''),[review,setReview]=useState<Prepared|null>(null),[pending,setPending]=useState<Prepared|null>(null),[result,setResult]=useState<'completed'|'failed'|null>(null),[busy,setBusy]=useState(false),[checking,setChecking]=useState(true),[enabled,setEnabled]=useState(false),[error,setError]=useState('')
 const session=useRef<Session|null>(null),lock=useRef(false),mounted=useRef(true),storageKey='pocket:native-send:'+p.owner+':'+p.network+(p.symbol==='EURC'?':EURC':'')
 const decimals=p.symbol==='EURC'?6:p.network==='solana'?9:18
 const feeDecimals=p.network==='solana'?9:18,feeSymbol=p.symbol==='EURC'?'ETH':p.symbol
 const digital=useDigitalRecipient({owner:p.owner,network:p.network,asset:p.symbol,address:recipient,change:value=>{setRecipient(value);setReview(null);setError('')},getAccessToken:p.getAccessToken,disabled:busy||!!p.payment||!!pending||!!review})
 useEffect(()=>{mounted.current=true;return()=>{mounted.current=false}},[])
 useEffect(()=>{p.onBusy(busy||approvalBusy);return()=>p.onBusy(false)},[busy,approvalBusy,p.onBusy])
 const api=useCallback(async(body?:Record<string,unknown>,approval?:string)=>{const token=await p.getAccessToken();if(!token)throw Error('Sign in to continue.');const r=await fetch(pocketApiUrl(p.network==='solana'?'/api/pocket/native-solana-send':'/api/pocket/native-send?includeEurc=1'),{method:body?'POST':'GET',headers:{authorization:'Bearer '+token,...(body?{'content-type':'application/json'}:{}),...(approval?{'x-pocket-payment-approval':approval}:{})},...(body?{body:JSON.stringify(body)}:{}),signal:AbortSignal.timeout(30000),cache:'no-store'});if(!body&&r.status===404)return {ok:true,enabled:false,pending:[]};const data=await r.json();if(!r.ok||!data.ok)throw Object.assign(Error(r.status>=500?'Could not check this transfer. Try again.':r.status===404?'Transfers on this network are not available yet.':data.error||'Could not check this transfer.'),{status:r.status});return data},[p.getAccessToken,p.network])
 const save=(next:Prepared)=>{localStorage.setItem(storageKey,JSON.stringify(next));if(mounted.current)setPending(next)}
 useEffect(()=>{
  let cancelled=false
  const load=async()=>{try{const data=await api();if(cancelled)return;setEnabled(data.enabled===true);const recovered=data.pending?.find((r:Prepared)=>r.quote.network===p.network&&r.quote.asset===p.symbol&&(!p.payment||r.quote.recipient.toLowerCase()===p.payment.request.recipientAddress?.toLowerCase()&&parseUnits(r.quote.amount,decimals)===parseUnits(p.payment.request.amount,decimals)));if(recovered)save(recovered);else{try{const cached=JSON.parse(localStorage.getItem(storageKey)||'null');if(cached?.quote?.network===p.network&&cached.quote.asset===p.symbol&&cached?.quoteToken&&(!p.payment||cached.quote.recipient.toLowerCase()===p.payment.request.recipientAddress?.toLowerCase()&&parseUnits(cached.quote.amount,decimals)===parseUnits(p.payment.request.amount,decimals)))setPending(cached)}catch{}}}catch(e){if(!cancelled)setError((e as Error).message)}finally{if(!cancelled)setChecking(false)}};void load();return()=>{cancelled=true}
 },[api,p.network,storageKey])
 const getSession=async()=>{session.current=await p.getSession();return session.current}
 const check=useCallback(async()=>{
  if(!pending||lock.current)return
  lock.current=true
  try{const current=await getSession();const data=await api({action:'status',quoteToken:pending.quoteToken,circleUserToken:current.userToken});if(!mounted.current)return
   if(data.status==='not_submitted'){localStorage.removeItem(storageKey);setPending(null);setReview(null);setError('Transfer cancelled.');return}
   if(data.status==='completed'&&p.payment&&data.txHash){p.payment.onSubmitted(data.txHash);localStorage.removeItem(storageKey);return}
   if(data.status==='completed'||data.status==='failed'){localStorage.removeItem(storageKey);setResult(data.status);setResultHash(data.txHash||'');setError('');void p.refresh()}
   else if(data.challengeId&&!pending.challengeId)save({...pending,challengeId:data.challengeId})
  }catch(e){session.current=null;if(mounted.current)setError((e as Error).message)}finally{lock.current=false}
 },[api,pending])
 // Do not open Circle authentication from a background timer. Resume explicitly after reload.
 useEffect(()=>{if(!pending||result||busy||!session.current)return;void check();const timer=setInterval(()=>{if(document.visibilityState==='visible'&&session.current)void check()},4000);return()=>clearInterval(timer)},[pending,result,busy,check])
 const prepare=async()=>{if(lock.current)return;lock.current=true;setBusy(true);setError('');setReviewNotice('');try{const current=await getSession();const data=await api({action:'quote',network:p.network,asset:p.symbol,recipient,amount,circleUserToken:current.userToken});if(mounted.current)setReview(data)}catch(e){if(mounted.current)setError((e as Error).message)}finally{lock.current=false;if(mounted.current)setBusy(false)}}
 const refreshExpiredReview=async()=>{
  if(!review)throw Error('Review this transfer first.')
  if(review.quote.expiresAt>Date.now()+20000)return
  setBusy(true);setError('');setReviewNotice('')
  try{
   const current=await getSession();const next=await api({action:'quote',network:p.network,asset:p.symbol,recipient:review.quote.recipient,amount:review.quote.amount,circleUserToken:current.userToken})
   if(mounted.current){setReview(next);setReviewNotice('Fee refreshed. Review the total and confirm.')}
  }catch(e){if(mounted.current)setError((e as Error).message)}finally{if(mounted.current)setBusy(false)}
  // New fee must be reviewed before PIN; never silently approve a replacement quote.
  throw Error('Review refreshed estimate')
 }
 const approveChallenge=async(next:Prepared)=>{if(!next.challengeId)return;const current=await getSession();if(p.network==='solana'){const signedTransaction=await executeCircleNativeSolanaChallenge({session:current as SolanaEmailSession,challengeId:next.challengeId,amount:next.quote.amount,totalAmount:formatUnits(BigInt(next.quote.totalUnits),9),recipient:next.quote.recipient});await api({action:'submit',quoteToken:next.quoteToken,signedTransaction});return}await executeCircleEvmEmailChallenge({session:current as CircleEvmEmailSession,challengeId:next.challengeId,approval:{asset:p.symbol as 'ETH'|'POL'|'EURC',amount:next.quote.amount,totalAmount:formatUnits(BigInt(next.quote.totalUnits),decimals)},pendingMessage:'Your transfer is still being checked. Reopen Send to check its status.'})}
 const confirm=async()=>{
  if(!review||lock.current)return
  const approval=takePocketPaymentApproval();if(!approval)throw Error('Confirm with your PIN or fingerprint.')
  lock.current=true;setBusy(true);setError('')
  try{const current=await getSession();save(review);const data=await api({action:'execute',quoteToken:review.quoteToken,circleUserToken:current.userToken},approval.token);const next={...review,challengeId:data.challengeId};save(next);if(!mounted.current)return;setReview(null);await approveChallenge(next)}catch(e){if(isPocketApprovalCancelled(e)&&session.current){try{const cancelled=await api({action:'cancel',quoteToken:review.quoteToken,circleUserToken:session.current.userToken});if(cancelled.status==='not_submitted'){localStorage.removeItem(storageKey);setPending(null);setReview(null);setError('Transfer cancelled.');return}}catch{}}session.current=null;if(mounted.current){const status=(e as {status?:number}).status;if([400,401,403,409].includes(status||0)){localStorage.removeItem(storageKey);setPending(null);setReview(null)}setReview(null);setError((e as Error).message)}}finally{lock.current=false;if(mounted.current)setBusy(false)}
 }
 const resume=async()=>{if(lock.current)return;setBusy(true);try{const current=await getSession();await check();if(pending&&!result){const state=await api({action:'status',quoteToken:pending.quoteToken,circleUserToken:current.userToken});if(state.status==='awaiting_approval')await approveChallenge({...pending,challengeId:state.challengeId})}}catch(e){setError((e as Error).message)}finally{setBusy(false)}}
 if(result)return <PocketTransactionSheet title="Outgoing" state={result==='completed'?'successful':'failed'} receipt={resultHash&&pending?pocketActivityReceipt({eventId:pending.quote.id,txHash:resultHash,chain:p.network,payer:pending.quote.walletAddress,recipient:pending.quote.recipient,amount:pending.quote.amount,assetSymbol:p.symbol,memo:'Sent',ts:pending.quote.issuedAt,source:'wallet-withdrawal',settlementType:'wallet_transfer',direction:'out',paycrestStatus:result==='completed'?'confirmed':'failed'}):null} amount={formatPocketAssetAmount(pending?.quote.amount||amount,p.symbol)+' '+p.symbol} onDone={()=>{setPending(null);setResult(null);setReview(null);setAmount('');setRecipient('')}}/>
 if(pending&&!review)return <PocketBottomSheet title="Confirm send" onClose={()=>{}} dismissible={false} showCloseButton={false} dismissOnBackdrop={false}>
  <PocketConfirmationDetails amount={formatPocketAssetAmount(pending.quote.amount,p.symbol)+' '+p.symbol} rows={[["Wallet address",<span className="break-all">{pending.quote.recipient}</span>],["Network",labels[p.network]],["Network fee",formatPocketAssetAmount(formatUnits(BigInt(pending.quote.feeUnits),feeDecimals),feeSymbol)+' '+feeSymbol],["Total",formatPocketAssetAmount(formatUnits(BigInt(pending.quote.totalUnits),decimals),p.symbol)+' '+p.symbol]]}/>
  <div className="mt-5"><PocketSlideAction approvalRequired={false} status={busy||session.current?'pending':'idle'} disabled={busy||!!session.current} onConfirm={resume} labels={{pending:'Confirming',idle:'Continue transfer'}}/></div>
  {error&&<p role="status" className="mt-3 text-xs text-gray-500">{error}</p>}
 </PocketBottomSheet>
 return <section className="pocket-send-form flex min-h-0 flex-1 flex-col">
  <div className="pocket-form-fields min-h-0 flex-1 space-y-4 overflow-y-auto overscroll-contain">
  <SendAvailable symbol={p.symbol}>{p.balance===null?p.balanceUnavailable?'Unavailable':<PocketAmountShimmer label="Updating balance"/>:formatPocketAssetAmount(p.balance,p.symbol)}</SendAvailable>
  {p.selectors}
  {p.payment?<PocketSendAddress value={recipient} disabled={busy||!!p.payment} solana={p.network==='solana'} network={p.network} onChange={value=>{setRecipient(value);setReview(null)}}/>:digital.fields}
  <PocketSendAmount onActivate={sendKeypad.show} value={amount} onChange={setAmount} symbol={p.symbol} decimals={decimals} disabled={busy||!!p.payment}/>
  </div>
  <div className="pocket-keypad-dock" style={{visibility:review?'hidden':undefined}}>
  {sendKeypad.open&&<PocketAmountKeypad presets={sendPresets(p.balance,decimals,setAmount)} value={amount} onChange={setAmount} decimals={decimals} disabled={busy||!!review}/>}
  <SendError message={digital.error||error||(!checking&&!enabled?"Transfers on this network are not available yet.":null)} retry={digital.retry}/>
  <button type="button" className="pocket-cta-primary w-full" disabled={busy||checking||!enabled||(!p.payment&&!digital.ready)||!recipient.trim()||! /^(?:0|[1-9]\d*)(?:\.\d+)?$/.test(amount)||Number(amount)<=0} onClick={()=>void prepare()}>{busy?'Preparing':checking?'Checking availability':'Continue'}</button>
  </div>
  {review&&<PocketBottomSheet title="Confirm send" showCloseButton dismissOnBackdrop={false} dismissible={!busy&&!pending&&!approvalBusy} onClose={()=>setReview(null)}>
   <PocketConfirmationDetails amount={formatPocketAssetAmount(review.quote.amount,p.symbol)+' '+p.symbol} rows={[["Wallet address",<span className="break-all">{review.quote.recipient}</span>],["Network",labels[p.network]],["Network fee",formatPocketAssetAmount(formatUnits(BigInt(review.quote.feeUnits),feeDecimals),feeSymbol)+' '+feeSymbol],["Total",formatPocketAssetAmount(formatUnits(BigInt(review.quote.totalUnits),decimals),p.symbol)+' '+p.symbol]]}/>
   {reviewNotice&&<p role="status" className="mt-3 text-xs text-gray-500">{reviewNotice}</p>}
   {error&&<p role="alert" className="mt-3 text-xs text-red-500">{error}</p>}
   {review.sufficientBalance===false&&review.balanceError&&<p role="status" className="mt-4 text-center text-xs text-gray-500">{review.balanceError}</p>}<div className="mt-5"><PocketSlideAction onPrepare={refreshExpiredReview} onApprovalBusyChange={setApprovalBusy} onConfirm={confirm} status={busy||pending?'pending':'idle'} disabled={busy||!!pending||review.sufficientBalance===false} labels={{idle:'Confirm send',disabled:review.sufficientBalance===false?'Insufficient balance':'Confirm send',pending:'Confirming'}}/></div>
  </PocketBottomSheet>}
 </section>
}
