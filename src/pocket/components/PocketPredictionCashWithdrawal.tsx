import PocketPredictIcon from './PocketPredictIcon'
import {cashSummary,WorldReceiptUnits} from './PocketWorldReceipt'
import {useCallback,useEffect,useRef,useState,type ReactNode} from 'react'
import PocketBottomSheet from './PocketBottomSheet'
import PocketTransactionSheet from './PocketTransactionSheet'
import PocketAmountKeypad,{pocketAmountKeyDown} from './PocketAmountKeypad'
import PocketSlideAction from './PocketSlideAction'
import PocketConfirmationDetails from './PocketConfirmationDetails'
import PocketPoweredByWorld from './PocketPoweredByWorld'
import {pocketApiUrl} from '../lib/pocketRoutes'
import {takePocketPaymentApproval} from '../lib/pocketPaymentApproval'
import {executeCirclePredictionWithdrawalChallenge,type SolanaEmailSession} from '../../lib/circleSolanaEmailWallet'
import usePocketDisplayCurrency from '../hooks/usePocketDisplayCurrency'
import usePocketFxQuote from '../hooks/usePocketFxQuote'
import {usePredictionSolRate} from '../hooks/usePredictionSolRate'
import {predictionEquivalent} from '../lib/pocketPredictionMoney'

type Quote={inputUnits:string;outputUnits:string;minimumOutputUnits:string;feeLamports:number;fundingLamports:number;requiredSolLamports:number;availableSolLamports:number;sufficientSol:boolean;expiresAt:number}
type Props={deposit?:boolean;cashAvailable:number;getAccessToken:()=>Promise<string|null>;getSolanaSession:()=>Promise<SolanaEmailSession>;onClose:()=>void;onComplete:()=>void}
const asUnits=(value:string)=>{if(!/^(?:0|[1-9][0-9]*)(?:\.[0-9]{1,6})?$/.test(value))return null;const [whole,fraction='']=value.split('.');try{return (BigInt(whole)*1_000_000n+BigInt((fraction+'000000').slice(0,6))).toString()}catch{return null}}
const fromUnits=(value:string)=>{const n=BigInt(value);return (n/1_000_000n).toString()+'.'+(n%1_000_000n).toString().padStart(6,'0')}
const format=(value:string)=>Number(fromUnits(value)).toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:6})
const formatCashInput=(value:string)=>Number(value||0).toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:6})

export default function PocketPredictionCashWithdrawal({deposit=false,cashAvailable,getAccessToken,getSolanaSession,onClose,onComplete}:Props){
  const [amount,setAmount]=useState('')
  const [phase,setPhase]=useState<'entry'|'quoting'|'review'|'confirming'|'processing'|'pending'|'success'|'failed'>('entry')
  const [quote,setQuote]=useState<Quote|null>(null)
  const [quoteToken,setQuoteToken]=useState('')
  const [now,setNow]=useState(Date.now())
  const [refreshingReview,setRefreshingReview]=useState(false)
  const [error,setError]=useState('')
  const [receipt,setReceipt]=useState<{txHash?:string;amountOut:string}|null>(null)
  const [approving,setApproving]=useState(false)
  const [updated,setUpdated]=useState(false)
  const sol=usePredictionSolRate(phase==='review',getAccessToken)
  const lock=useRef(false),mounted=useRef(true)
  const currency=usePocketDisplayCurrency()
  const fx=usePocketFxQuote(1,currency!=='USDC',currency==='UGX'?'UGX':'NGN',true)
  useEffect(()=>{mounted.current=true;return()=>{mounted.current=false}},[])
  useEffect(()=>{if(phase!=='review'||!quote)return;const timer=window.setInterval(()=>setNow(Date.now()),1000);return()=>window.clearInterval(timer)},[phase,quote])
  const api=useCallback(async(body:Record<string,unknown>,approval?:string)=>{
    const token=await getAccessToken();if(!token)throw Error('Sign in to Pocket.')
    const response=await fetch(pocketApiUrl('/api/pocket/world/cash-withdrawal'),{method:'POST',headers:{'content-type':'application/json',authorization:'Bearer '+token,...(approval?{'x-pocket-payment-approval':approval}:{})},body:JSON.stringify({...body,cashFlow:deposit?'deposit':'withdraw'}),cache:'no-store',signal:AbortSignal.timeout(30000)})
    const data=await response.json().catch(()=>({ok:false}));if(!response.ok||!data.ok)throw Object.assign(Error(data.error||'Withdrawal unavailable.'),{status:response.status});if(body.action==='quote'&&(Boolean(data.quote?.deposit)!==deposit||data.quote?.inputUnits!==body.inputUnits))throw Error('The transfer details changed. Try again.')
    if(body.action==='quote'){
      const q=data.quote
      const positive=(v:unknown)=>typeof v==='string'&&/^[1-9]\d{0,19}$/.test(v)
      if(!positive(q.outputUnits)||!positive(q.minimumOutputUnits)||BigInt(q.minimumOutputUnits)>BigInt(q.outputUnits)||
        !Number.isSafeInteger(q.requiredSolLamports)||q.requiredSolLamports<0||typeof q.sufficientSol!=='boolean'||
        !Number.isFinite(q.expiresAt)||q.expiresAt<=Date.now()||typeof data.quoteToken!=='string'||!data.quoteToken.trim())
        throw Error('Could not verify this estimate. Try again.')
    }
    return data
  },[getAccessToken,deposit])
  const getQuote=useCallback(async()=>{
    const inputUnits=asUnits(amount)
    if(!Number.isFinite(cashAvailable)||!inputUnits||BigInt(inputUnits)<500000n){setError(deposit?'Enter at least 0.50 USDC.':'Enter at least 0.50 CASH.');return}
    if(Number(fromUnits(inputUnits))>cashAvailable){setError(deposit?'Not enough Solana USDC.':'Not enough CASH in your World balance.');return}
    if(lock.current)return
    lock.current=true;setQuote(null);setQuoteToken('');setPhase('quoting');setError('')
    try{const data=await api({action:'quote',inputUnits});if(!mounted.current)return;setQuote(data.quote);setQuoteToken(data.quoteToken);setUpdated(false);setPhase('review')}
    catch(reason){if(mounted.current){setError((reason as Error).message||'Withdrawal estimate unavailable.');setPhase('entry')}}
    finally{lock.current=false}
  },[amount,cashAvailable,api])
  const refreshReviewQuote=useCallback(async(current:Quote)=>{
    if(lock.current)return
    lock.current=true;setRefreshingReview(true);setError('')
    try{const data=await api({action:'quote',inputUnits:current.inputUnits});if(!mounted.current)return;setQuote(data.quote);setQuoteToken(data.quoteToken);setUpdated(true)}
    catch(reason){if(mounted.current)setError((reason as Error).message||'Could not update the withdrawal estimate. Try again.')}
    finally{lock.current=false;if(mounted.current)setRefreshingReview(false)}
  },[api])
  const finish=useCallback((data:{txHash?:string;amountOut?:string})=>{
    if(!data.amountOut||!/^[1-9]\d{0,19}$/.test(data.amountOut)){
      if(mounted.current)setPhase('pending')
      return
    }
    if(mounted.current){setReceipt({txHash:data.txHash,amountOut:data.amountOut});setPhase('success')}
    onComplete()
  },[onComplete])
  const pollStatus=useCallback(async()=>{
    if(!quoteToken)return
    setPhase('processing');setError('')
    const delays=[0,1000,2000,4000,8000,12000]
    for(let i=0;i<delays.length&&mounted.current;i++){
      if(delays[i])await new Promise(resolve=>setTimeout(resolve,delays[i]))
      let state:any
      try{state=await api({action:'status',quoteToken})}catch{continue}
      if(state.status==='completed'){finish({txHash:state.txHash,amountOut:state.amountOut});return}
      if(['failed','not_submitted','cancelled'].includes(state.status)){setError('Withdrawal did not complete. Review the status before trying again.');setPhase('failed');return}
    }
    if(mounted.current){setError('A submitted transaction is still being checked. Follow it in Activity before starting another withdrawal.');setPhase('pending')}
  },[quoteToken,api,finish])
  const confirm=useCallback(async()=>{
    if(!quote||!quoteToken||lock.current)return
    const approval=takePocketPaymentApproval()
    if(quote.expiresAt<=Date.now()||!quote.sufficientSol){await refreshReviewQuote(quote);return}
    if(!approval){setError('Confirm with your PIN or fingerprint.');return}
    lock.current=true;setPhase('confirming');setError('')
    let challengeCreated=false,signed=false
    try{
      const session=await getSolanaSession()
      if(quote.expiresAt<=Date.now()){if(mounted.current){setNow(Date.now());setPhase('review');setError('Estimate expired. Confirm again to review a fresh estimate.')}return}
      const started=await api({action:'execute',quoteToken,circleUserToken:session.userToken},approval.token)
      if(!started.challengeId)throw Error('Withdrawal approval could not start.')
      challengeCreated=true
      const signedTransaction=await executeCirclePredictionWithdrawalChallenge({session,challengeId:started.challengeId,withdrawal:{deposit,inputCash:format(quote.inputUnits),outputUsdc:format(quote.outputUnits)}})
      signed=true;if(mounted.current)setPhase('processing')
      let submitted:any
      try{submitted=await api({action:'submit',quoteToken,signedTransaction})}catch(submitReason){
        // A lost HTTP response can follow a server-side persist/broadcast. Check the
        // journal first; replay only these exact signed bytes if no hash was recorded.
        let state:any
        try{state=await api({action:'status',quoteToken})}catch{}
        if(state?.status==='completed'){finish({txHash:state.txHash,amountOut:state.amountOut});return}
        if(['failed','not_submitted','cancelled'].includes(state?.status))throw Error('Withdrawal did not reach Solana. Get a fresh estimate and try again.')
        if(state?.txHash||state?.status==='pending'){await pollStatus();return}
        const statusCode=(submitReason as Error&{status?:number})?.status
        if(state?.status==='awaiting_approval'&&(!statusCode||statusCode>=500)){
          try{submitted=await api({action:'submit',quoteToken,signedTransaction})}
          catch{
            let finalState:any
            try{finalState=await api({action:'status',quoteToken})}catch{}
            if(finalState?.status==='completed'){finish({txHash:finalState.txHash,amountOut:finalState.amountOut});return}
            if(finalState?.txHash||finalState?.status==='pending'){await pollStatus();return}
            if(finalState?.status==='awaiting_approval'){
              await api({action:'cancel',quoteToken}).catch(()=>{})
              throw Error('Pocket could not submit this withdrawal. No Solana transaction was recorded; get a fresh estimate and try again.')
            }
            setError('Pocket could not verify the withdrawal submission. Check Activity before trying again.');setPhase('pending');return
          }
        }else if(state?.status==='awaiting_approval'){
          await api({action:'cancel',quoteToken}).catch(()=>{})
          throw Error((submitReason as Error)?.message||'Pocket could not submit this withdrawal. No Solana transaction was recorded.')
        }else{
          setError('Pocket could not verify whether the withdrawal was submitted. Check Activity before trying again.');setPhase('pending');return
        }
      }
      if(submitted?.status==='completed'){finish({txHash:submitted.txHash,amountOut:submitted.amountOut});return}
      if(submitted&&['failed','not_submitted','cancelled'].includes(submitted.status))throw Error('Withdrawal did not reach Solana.')
      await pollStatus()
    }catch(reason){if(challengeCreated&&!signed)await api({action:'cancel',quoteToken}).catch(()=>{});if(mounted.current){setError((reason as Error).message||'Withdrawal could not be completed.');setPhase('failed')}}
    finally{lock.current=false}
  },[quote,quoteToken,getSolanaSession,api,finish,pollStatus,refreshReviewQuote])
  const retryQuote=()=>{setQuote(null);setQuoteToken('');setError('');setPhase('entry')}
  const equivalent=(n:number)=>currency==='USDC'?null:predictionEquivalent(n,currency,fx.quote)
  const localEquivalent=equivalent(Number(amount)||0)
  const fee=quote?<WorldReceiptUnits fee symbol="SOL" amount={(quote.requiredSolLamports/1e9).toLocaleString('en-US',{maximumFractionDigits:9})} equivalent={sol?predictionEquivalent(quote.requiredSolLamports/1e9*sol,currency,fx.quote):null}/>:null
  const credited=receipt?.amountOut||quote?.outputUnits
  const outputSymbol=deposit?'CASH':'USDC'
  const inputSymbol=deposit?'USDC':'CASH'
  const receiptRows: Array<[string,ReactNode]> = [
    ['From',deposit?'Pocket Solana wallet':'World balance'],
    ...(deposit?[['Paid with',<WorldReceiptUnits amount={quote?format(quote.inputUnits):amount} symbol={inputSymbol} equivalent={equivalent(Number(amount))}/>] as [string,ReactNode]]:[]),
    ...(!deposit&&receipt?[['Received',<WorldReceiptUnits amount={format(receipt.amountOut)} symbol={outputSymbol} equivalent={equivalent(Number(receipt.amountOut)/1e6)}/>] as [string,ReactNode]]:[]),
    ['To',deposit?'World balance':'Pocket Solana wallet'],
    ...(quote?[['Est. network cost',fee] as [string,ReactNode]]:[]),
    ['Network','Solana'],
    ...(receipt?.txHash?[['Transaction',receipt.txHash] as [string,string]]:[]),
  ]
  const withdrawnUnits=deposit&&credited?Number(credited)/1e6:quote?Number(quote.inputUnits)/1e6:Number(amount)||0
  const withdrawnEquivalent=equivalent(withdrawnUnits)
  const withdrawnAmountContent=<span className="flex flex-col items-center"><WorldReceiptUnits amount={cashSummary(withdrawnUnits)} symbol="CASH"/>{withdrawnEquivalent&&<span className="mt-1 text-xs font-medium tabular-nums text-gray-500 dark:text-gray-400">{withdrawnEquivalent}</span>}</span>
  const detailsAmountContent=<WorldReceiptUnits equivalent={withdrawnEquivalent} amount={deposit&&credited?format(credited):quote?format(quote.inputUnits):formatCashInput(amount)} symbol="CASH"/>
  if(phase==='success'&&receipt)return <PocketTransactionSheet title={deposit?'World cash deposit':'Cash withdrawal'} headerIcon={<PocketPredictIcon className="h-5 w-5"/>} detailsHeroIcon={<PocketPredictIcon className="h-14 w-14"/>} predictSuccess state="successful" statusLabel={deposit?'Cash deposited':'Cash withdrawn'} amountContent={withdrawnAmountContent} detailsAmountContent={detailsAmountContent} detailsRows={receiptRows} detailsActionLabel="View details" detailsDoneLabel="Done" detailsReceipt footer={<PocketPoweredByWorld compact/>} onDone={onClose}/>
  if(phase==='pending')return <PocketTransactionSheet title={deposit?'World cash deposit':'Cash withdrawal'} headerIcon={<PocketPredictIcon className="h-5 w-5"/>} state="pending" statusLabel={deposit?'Checking deposit':'Checking withdrawal'} detail={deposit?'Check Activity before making another deposit.':'Check Activity before starting another withdrawal.'} footer={<PocketPoweredByWorld compact/>} onDone={onClose} successHaptic={false}/>
  const working=phase==='confirming'||phase==='processing'
  const quoting=phase==='quoting'
  const blocked=working||quoting||refreshingReview||approving
  const title=deposit?'Confirm deposit':'Confirm withdrawal'
  const tooSmall=BigInt(asUnits(amount)||'0')<500000n
  const insufficient=!Number.isFinite(cashAvailable)||Number(amount)>cashAvailable
  const message=error||(phase==='review'&&quote&&!quote.sufficientSol?'Add SOL to your Solana wallet to cover the network cost.':phase==='entry'&&amount&&tooSmall?'Minimum 0.50 '+inputSymbol+'.':phase==='entry'&&insufficient?'Insufficient '+inputSymbol+' balance.':'')
  function change(next:string){if(!lock.current){setAmount(next);setError('')}}
  return <PocketBottomSheet title={deposit?'Deposit to World':'Withdraw to Pocket'} onClose={onClose} dismissible={!blocked} showCloseButton={false} swipeToClose dismissOnBackdrop={false} onBack={quote?retryQuote:undefined}>
    <div className="space-y-3">
      {!blocked&&<button type="button" className="sr-only focus:not-sr-only" onClick={onClose}>Close</button>}
      {quote&&!quoting?<PocketConfirmationDetails amount={format(quote.outputUnits)}
        amountContent={<WorldReceiptUnits amount={format(quote.outputUnits)} symbol={outputSymbol}/>}
        equivalentContent={<p className="mt-1 text-center text-xs text-gray-500 dark:text-gray-400">Estimated receipt{equivalent(Number(quote.outputUnits)/1e6)?' · '+equivalent(Number(quote.outputUnits)/1e6):''}</p>}
        rows={[
          ['Paid with',<WorldReceiptUnits amount={format(quote.inputUnits)} symbol={inputSymbol} equivalent={localEquivalent}/>],
          ['To',deposit?'World balance':'Pocket Solana wallet'],
          ['Minimum received',<WorldReceiptUnits symbol={outputSymbol} amount={format(quote.minimumOutputUnits)}/>],
          ['Est. network cost',fee],['Network','Solana']
        ]}/>:<>
        <div className="flex min-h-14 items-center justify-between gap-2 rounded-2xl bg-gray-50 px-4 text-sm dark:bg-white/[0.035]">
          <span>{deposit?'Solana USDC available':'World balance'}</span>
          <WorldReceiptUnits amount={cashAvailable.toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:6})} symbol={inputSymbol}/>
        </div>
        <div className="py-3 text-center"><input aria-label={deposit?'USDC deposit amount':'CASH withdrawal amount'} value={amount||'0'} readOnly inputMode="none" disabled={quoting} onKeyDown={event=>pocketAmountKeyDown(event,amount,change)} className={'w-full bg-transparent text-center font-semibold tabular-nums outline-none '+(amount.length>10?'text-2xl':'text-4xl')}/>
        {localEquivalent&&<p className="mt-1 text-sm tabular-nums text-gray-500 dark:text-gray-400">{localEquivalent}</p>}</div>
        <PocketAmountKeypad value={amount} onChange={change} disabled={quoting} presets={{busy:false,disabled:cashAvailable<=0,error:'',clearError:()=>setError(''),select(percent){
          const available=BigInt(Math.floor(cashAvailable*1e6+1e-8))
          change(fromUnits(String(available*BigInt(percent)/100n)).replace(/0+$/,'').replace(/\.$/,''))
        }}}/>
      </>}
      <div className="pocket-bank-progress space-y-3 pt-1">
        {message?<p role="alert" className="pocket-bank-payment-error">{deposit?message.replace(/withdrawal/gi,'deposit'):message}</p>:
          phase==='review'&&updated?<p role="status" className="text-center text-sm">Estimate updated. Review the amounts and confirm.</p>:
          !amount?<p className="text-center text-xs text-gray-500 dark:text-gray-400">Minimum 0.50 {inputSymbol}</p>:null}
        {working?<button type="button" disabled aria-busy="true" className="pocket-cta-primary w-full"><span>Confirming</span></button>:
          phase==='review'&&quote?(quote.expiresAt<=now||!quote.sufficientSol||refreshingReview?
          <button type="button" className="pocket-cta-primary w-full" disabled={blocked} aria-busy={refreshingReview} onClick={()=>void refreshReviewQuote(quote)}><span>{quote.sufficientSol?title:'Check SOL balance'}</span></button>:
          <PocketSlideAction disabled={false} approvalRequired onApprovalBusyChange={setApproving} onConfirm={()=>void confirm()} onPrepare={async()=>{
            if(quote.expiresAt<=Date.now()){await refreshReviewQuote(quote);throw Error('Review updated')}
          }} status="idle" labels={{idle:title,disabled:title,pending:'Confirming'}}/>):
          <button type="button" className="pocket-cta-primary w-full" disabled={blocked||tooSmall||insufficient} aria-busy={quoting} onClick={()=>void getQuote()}><span>Continue</span></button>}
      </div>
    </div>
  </PocketBottomSheet>
}
