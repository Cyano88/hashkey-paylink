import {useCallback,useEffect,useRef,useState,type ReactNode} from 'react'
import PocketBottomSheet from './PocketBottomSheet'
import PocketTransactionSheet from './PocketTransactionSheet'
import PocketAmountKeypad,{pocketAmountKeyDown} from './PocketAmountKeypad'
import PocketConfirmationDetails from './PocketConfirmationDetails'
import PocketAmountShimmer from './PocketAmountShimmer'
import {Loader2} from './PocketIcons'
import PocketPoweredByWorld from './PocketPoweredByWorld'
import PocketWorldCashIcon from './PocketWorldCashIcon'
import {pocketApiUrl} from '../lib/pocketRoutes'
import {executeCirclePredictionWithdrawalChallenge,type SolanaEmailSession} from '../../lib/circleSolanaEmailWallet'
import usePocketDisplayCurrency from '../hooks/usePocketDisplayCurrency'
import usePocketFxQuote from '../hooks/usePocketFxQuote'
import {pocketPredictionMoney} from '../lib/pocketPredictionMoney'

type Quote={inputUnits:string;outputUnits:string;minimumOutputUnits:string;feeLamports:number;fundingLamports:number;requiredSolLamports:number;availableSolLamports:number;sufficientSol:boolean;expiresAt:number}
type Props={cashAvailable:number;getAccessToken:()=>Promise<string|null>;getSolanaSession:()=>Promise<SolanaEmailSession>;onClose:()=>void;onComplete:()=>void}
const asUnits=(value:string)=>{if(!/^(?:0|[1-9][0-9]*)(?:\.[0-9]{1,6})?$/.test(value))return null;const [whole,fraction='']=value.split('.');try{return (BigInt(whole)*1_000_000n+BigInt((fraction+'000000').slice(0,6))).toString()}catch{return null}}
const fromUnits=(value:string)=>{const n=BigInt(value);return (n/1_000_000n).toString()+'.'+(n%1_000_000n).toString().padStart(6,'0')}
const format=(value:string)=>Number(fromUnits(value)).toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:6})
const formatCashInput=(value:string)=>Number(value||0).toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:4})

export default function PocketPredictionCashWithdrawal({cashAvailable,getAccessToken,getSolanaSession,onClose,onComplete}:Props){
  const [amount,setAmount]=useState('')
  const [phase,setPhase]=useState<'entry'|'quoting'|'review'|'confirming'|'processing'|'pending'|'success'|'failed'>('entry')
  const [quote,setQuote]=useState<Quote|null>(null)
  const [quoteToken,setQuoteToken]=useState('')
  const [refreshingReview,setRefreshingReview]=useState(false)
  const [error,setError]=useState('')
  const [receipt,setReceipt]=useState<{txHash?:string;amountOut:string}|null>(null)
  const lock=useRef(false),mounted=useRef(true)
  const currency=usePocketDisplayCurrency()
  const fx=usePocketFxQuote(1,currency!=='USDC',currency==='UGX'?'UGX':'NGN',true)
  useEffect(()=>{mounted.current=true;return()=>{mounted.current=false}},[])
  const api=useCallback(async(body:Record<string,unknown>)=>{
    const token=await getAccessToken();if(!token)throw Error('Sign in to Pocket.')
    const response=await fetch(pocketApiUrl('/api/pocket/world/cash-withdrawal'),{method:'POST',headers:{'content-type':'application/json',authorization:'Bearer '+token},body:JSON.stringify(body),cache:'no-store',signal:AbortSignal.timeout(30000)})
    const data=await response.json().catch(()=>({ok:false}));if(!response.ok||!data.ok)throw Object.assign(Error(data.error||'Withdrawal unavailable.'),{status:response.status,code:data.code});return data
  },[getAccessToken])
  const inputUnits=asUnits(amount)
  const amountHint=cashAvailable<0.5?'Withdrawals start at 0.50 CASH. Your World balance is below the minimum.'
    :Number(amount)>cashAvailable?'Enter an amount within your World balance.'
    :!inputUnits||BigInt(inputUnits)<500000n?'Enter at least 0.50 CASH.':''
  const getQuote=useCallback(async()=>{
    if(!inputUnits||amountHint){setError(amountHint);return}
    if(lock.current)return
    lock.current=true;setPhase('quoting');setError('')
    try{const data=await api({action:'quote',inputUnits});if(!mounted.current)return;setQuote(data.quote);setQuoteToken(data.quoteToken);setPhase('review')}
    catch(reason){if(mounted.current){setError((reason as Error).message||'Withdrawal estimate unavailable.');setPhase('entry')}}
    finally{lock.current=false}
  },[inputUnits,amountHint,api])
  const refreshReviewQuote=useCallback(async(current:Quote)=>{
    if(lock.current)return
    lock.current=true;setRefreshingReview(true);setQuoteToken('');setError('')
    try{const data=await api({action:'quote',inputUnits:current.inputUnits});if(!mounted.current)return;setQuote(data.quote);setQuoteToken(data.quoteToken);setError('Estimate updated. Confirm withdrawal to continue.')}
    catch(reason){if(mounted.current)setError((reason as Error).message||'Could not update the withdrawal estimate. Try again.')}
    finally{lock.current=false;if(mounted.current)setRefreshingReview(false)}
  },[api])
  const finish=useCallback((data:{txHash?:string;amountOut?:string})=>{
    if(!data.amountOut)return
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
      if(state.status==='awaiting_approval'&&!state.txHash){setError('Pocket has no transaction signature yet. Check Activity before starting another withdrawal.');setPhase('failed');return}
    }
    if(mounted.current){setError('Pocket is checking the withdrawal status. Check Activity before starting another withdrawal.');setPhase('pending')}
  },[quoteToken,api,finish])
  const confirm=useCallback(async()=>{
    if(!quote||lock.current)return
    if(!quoteToken||quote.expiresAt<=Date.now()){await refreshReviewQuote(quote);return}
    if(!quote.sufficientSol){setError('Add SOL for the withdrawal fee.');return}
    lock.current=true;setPhase('confirming');setError('')
    let challengeCreated=false,signed=false,needsRefresh=false
    try{
      const session=await getSolanaSession()
      const started=await api({action:'execute',quoteToken,circleUserToken:session.userToken})
      if(!started.challengeId)throw Error('Withdrawal approval could not start.')
      challengeCreated=true
      const signedTransaction=await executeCirclePredictionWithdrawalChallenge({session,challengeId:started.challengeId,withdrawal:{inputCash:format(quote.inputUnits),outputUsdc:format(quote.outputUnits)}})
      signed=true;if(mounted.current)setPhase('processing')
      let submitted:any
      try{submitted=await api({action:'submit',quoteToken,signedTransaction})}catch(submitReason){
        if((submitReason as {code?:string}).code==='withdrawal_review_expired')throw submitReason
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
    }catch(reason){
      needsRefresh=(reason as {code?:string}).code==='withdrawal_review_expired'
      if(challengeCreated&&!signed){
        const state=await api({action:'cancel',quoteToken}).catch(()=>null)
        if(state?.status==='cancelled'&&Date.now()>=quote.expiresAt)needsRefresh=true
      }
      if(mounted.current){
        if(needsRefresh)setPhase('review')
        else {setError((reason as Error).message||'Withdrawal could not be completed.');setPhase('failed')}
      }
    }finally{
      lock.current=false
      if(needsRefresh&&mounted.current)await refreshReviewQuote(quote)
    }
  },[quote,quoteToken,getSolanaSession,api,finish,pollStatus,refreshReviewQuote])
  const retryQuote=()=>{setQuote(null);setQuoteToken('');setError('');setPhase('entry')}
  const localEquivalent=pocketPredictionMoney(Number(amount)||0,currency,fx.quote)
  const receiptRows: Array<[string,ReactNode]> = [
    ['From','World balance'],
    ['Withdrawn',<span>{quote?format(quote.inputUnits):amount} CASH</span>],
    ['Received',<span className="inline-flex items-center justify-end gap-1.5"><img src="/brand/usdc-circle-logo.png" alt="" aria-hidden="true" className="h-4 w-4 rounded-full object-contain grayscale contrast-200 dark:invert"/><span>{receipt?format(receipt.amountOut):quote?format(quote.outputUnits):'—'} USDC</span></span>],
    ['To','Pocket Solana wallet'],
    ...(quote?[['Network cost','SOL '+(quote.requiredSolLamports/1e9).toFixed(8)] as [string,string]]:[]),
    ...(receipt?.txHash?[['Transaction',receipt.txHash] as [string,string]]:[]),
  ]
  const withdrawnUnits=quote?Number(quote.inputUnits)/1e6:Number(amount)||0
  const withdrawnEquivalent=pocketPredictionMoney(withdrawnUnits,currency,fx.quote)
  const withdrawnAmountContent=<span className="flex flex-col items-center"><span className="inline-flex items-center gap-2"><PocketWorldCashIcon className="h-5 w-5 shrink-0"/><span>{quote?format(quote.inputUnits):formatCashInput(amount)}</span></span>{withdrawnEquivalent&&<span className="mt-1 text-xs font-medium tabular-nums text-gray-500 dark:text-gray-400">{withdrawnEquivalent}</span>}</span>
  const detailsAmountContent=<span>{quote?format(quote.inputUnits):formatCashInput(amount)} CASH</span>
  if(phase==='success'&&receipt)return <PocketTransactionSheet title="Cash withdrawal" headerIcon={<PocketWorldCashIcon className="h-5 w-5"/>} detailsHeroIcon={<PocketWorldCashIcon className="h-14 w-14"/>} state="successful" statusLabel="Cash withdrawn" amountContent={withdrawnAmountContent} detailsAmountContent={detailsAmountContent} detailsRows={receiptRows} detailsActionLabel="View details" detailsDoneLabel="Done" detailsReceipt footer={<PocketPoweredByWorld compact/>} onDone={onClose}/>
  if(phase==='pending')return <PocketTransactionSheet title="Cash withdrawal" headerIcon={<PocketWorldCashIcon className="h-5 w-5"/>} state="pending" statusLabel="Checking withdrawal" detail={error||'Your USDC is being confirmed in your Pocket Solana wallet. Activity will update when it completes.'} footer={<PocketPoweredByWorld compact/>} onDone={onClose} successHaptic={false}/>
  return <PocketBottomSheet title="Withdraw to Pocket" onClose={onClose} dismissible={phase!=='confirming'&&phase!=='processing'}>
    <div className="space-y-3">
        {phase==='review'||phase==='confirming'||phase==='processing'||phase==='failed'?<>
          <PocketConfirmationDetails amount={'USDC '+(quote?format(quote.outputUnits):'—')} amountIcon={<img src="/brand/usdc-circle-logo.png" alt="" aria-hidden="true" className="h-5 w-5 rounded-full object-contain grayscale contrast-200 dark:invert"/>} rows={[
            ['From',quote?format(quote.inputUnits)+' CASH':amount+' CASH'],
            ['To','Pocket'],
            ...(quote?[['Minimum received',<span className="inline-flex items-center justify-end gap-1.5"><img src="/brand/usdc-circle-logo.png" alt="" aria-hidden="true" className="h-4 w-4 rounded-full object-contain grayscale contrast-200 dark:invert"/><span>{format(quote.minimumOutputUnits)}</span></span>] as [string,ReactNode],['Network cost','SOL '+(quote.requiredSolLamports/1e9).toFixed(8)] as [string,string]]:[]),
          ]}/>
          {quote&&!quote.sufficientSol&&<p className="mt-3 text-center text-xs text-amber-700 dark:text-amber-300">Add SOL to cover the network fee.</p>}
        </>:<>
          <div className="py-3 text-center"><input aria-label="CASH withdrawal amount" value={amount||'0'} readOnly inputMode="none" onKeyDown={event=>pocketAmountKeyDown(event,amount,setAmount)} className="w-full bg-transparent text-center text-5xl font-semibold tabular-nums outline-none"/><p className="mt-2 flex min-h-6 items-center justify-center text-base tabular-nums text-gray-500 dark:text-gray-400">{localEquivalent??(fx.loading?<PocketAmountShimmer label="Loading local equivalent" className="w-20"/>:'Equivalent unavailable')}</p></div>
          <div className="flex min-h-14 items-center justify-between rounded-2xl bg-gray-50 px-4 dark:bg-white/[0.035]"><div><p className="text-xs text-gray-500 dark:text-gray-400">Withdraw from</p><p className="mt-1 text-sm font-semibold">World balance</p></div><p className="text-right text-sm font-semibold tabular-nums">{cashAvailable.toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:6})} CASH</p></div>
          <div className="grid grid-cols-4 gap-2">{[25,50,75,100].map(percent=><button key={percent} type="button" onClick={()=>{const next=cashAvailable*percent/100;setAmount(next.toFixed(6).replace(/0+$/,'').replace(/\.$/,''));setError('')}} className="min-h-11 rounded-full bg-gray-100 text-sm font-semibold dark:bg-white/[0.06]">{percent===100?'Max':percent+'%'}</button>)}</div>
          <PocketAmountKeypad value={amount} onChange={value=>{setAmount(value);setError('')}} disabled={phase==='quoting'}/>
        </>}
      <div className="space-y-3 pt-1">
        {phase==='entry'&&amountHint&&!error&&<p role="status" className="text-center text-sm text-gray-500 dark:text-gray-400">{amountHint}</p>}
        {error&&<p role="alert" className="text-center text-sm text-rose-600 dark:text-rose-300">{error}</p>}
        {phase==='review'?<button type="button" className="pocket-cta-primary w-full" disabled={!quote||refreshingReview} aria-busy={refreshingReview} onClick={()=>void confirm()}>{refreshingReview?'Updating estimate':'Confirm withdrawal'}</button>:phase==='confirming'||phase==='processing'?<button type="button" disabled aria-busy="true" className="pocket-cta-primary flex w-full items-center justify-center gap-2"><Loader2 className="h-4 w-4 animate-spin"/>{phase==='confirming'?'Confirming withdrawal':'Withdrawing'}</button>:phase==='failed'?<div className="grid grid-cols-2 gap-3"><button type="button" className="pocket-cta-secondary" onClick={retryQuote}>Edit amount</button><button type="button" className="pocket-cta-primary" onClick={()=>{setError('');void getQuote()}}>Try again</button></div>:<button type="button" className="pocket-cta-primary w-full" disabled={phase==='quoting'||Boolean(amountHint)} onClick={()=>void getQuote()}>{phase==='quoting'?<><Loader2 className="mr-2 inline h-4 w-4 animate-spin"/>Getting estimate</>: 'Continue'}</button>}
      </div>
    </div>
  </PocketBottomSheet>
}
