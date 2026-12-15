import {approvePocketSigningRetry} from '../lib/pocketPaymentApproval'
import {belowSwapMinimum,SWAP_MINIMUM_MESSAGE} from '../lib/pocketSwapMinimum'
import usePocketSwapFiat from '../hooks/usePocketSwapFiat'
import PocketSwapPaidWith from './PocketSwapPaidWith'
import {registerPocketRefreshHandler} from '../lib/pocketRefresh'
import PocketBalanceRefresh from './PocketBalanceRefresh'
import {POCKET_BRIDGE_QUOTE_DEBOUNCE_MS} from '../lib/pocketBridgeQuoteTiming'
import {POCKET_SWAP_REVIEW_WINDOW_MS} from '../lib/pocketSwapReviewWindow'
import usePocketAmountPresets from '../hooks/usePocketAmountPresets'
import {pocketPercentage} from '../lib/pocketAmountPresets'
import PocketActionFeedback from './PocketActionFeedback'
import {isPocketApprovalCancelled} from '../lib/pocketApprovalCancelled'
import {usePocketSelectorValuation} from './PocketSelectorValuation'
import { ARC_PAYMENT_ASSETS, arcPaymentValueUsd, arcPaymentTotalUsd, curatedArcPaymentTokens } from '../lib/pocketArcPaymentAssets'
import PocketAmountKeypad from './PocketAmountKeypad'
import PocketExchangeLayout from './PocketExchangeLayout'
import {beginPocketOperation,endPocketOperation,trackPocketOperation,migratePocketOperations,readPocketOperations,POCKET_OPERATIONS_UPDATED} from '../lib/pocketOperationRecovery'
import { pocketPricingMessage } from '../lib/pocketPricingMessage'
import PocketExchangeProgressSheet from './PocketExchangeProgressSheet'
import { PocketSkeletonBar } from './PocketContentSkeletons'
import {formatPocketDisplayAmount} from '../lib/pocketMoney'
import PocketFundingAction from './PocketFundingAction'
import {fundingShortfall,amountExceedsBalance} from '../lib/pocketFundingShortfall'
import { useCallback, useEffect, useRef, useState } from 'react'
import { executeCircleEvmEmailChallenge, type CircleEvmEmailSession } from '../../lib/circleEvmEmailWallet'
import usePocketPageVisible from '../hooks/usePocketPageVisible'
import PocketArcTokenPicker from './PocketArcTokenPicker'
import PocketSlideAction from './PocketSlideAction'
import { ConversionRefreshButton } from './PocketConversionReview'
import PocketSwapConfirmationSheet from './PocketSwapConfirmationSheet'
import PocketConfirmationDetails from './PocketConfirmationDetails'
import { pocketApiUrl } from '../lib/pocketRoutes'

type Token = { address: string; symbol: string; name: string; decimals: number; balance: string | null; balanceStatus: string; logoURI?: string; priceUSD?:number }
type Quote = { id: string; amount: string; expectedOut: string; minimumOut: string; expiresAt: number; tokenIn: Token; tokenOut: Token; gasUsdc: string; fees: { name: string; amount: string; symbol: string; included: boolean }[] }
type Pending = { quoteToken: string; quote: Quote; challengeId?: string; txHash?: string; approvalCompleted?: boolean; walletAddress: string }
type Props = { displayBalance?(symbol:string):number|string|undefined; initialInputAsset?:string;onInputAssetChange?(asset:string):void; onValueChange?(value:{total:number|null;loading:boolean}):void;  onTracked?(id:string):void; request?(body?:Record<string,unknown>,tokenAddress?:string):Promise<any>; storageScope?:string; enabled?: boolean; onBusyChange?(busy: boolean): void; email: string; getAccessToken(): Promise<string | null>; ensureWallet(): Promise<{ address: string } | null>; getSession(address: string): Promise<CircleEvmEmailSession>; refresh(): Promise<unknown> }

export default function PocketArcSwapPanel(props: Props) {
  const visible = usePocketPageVisible()
  const [reviewOpen,setReviewOpen]=useState(false)
  const [checkingStatus,setCheckingStatus]=useState(false)
  const [recoveryState,setRecoveryState]=useState('processing')
  const [failed,setFailed]=useState<Pending|null>(null)
  const [completed,setCompleted]=useState<{quote:Quote;txHash?:string;amountOut?:string}|null>(null)
  const [approvalBusy, setApprovalBusy] = useState(false)
  const [tokens, setTokens] = useState<Token[]>([])
  const [tokenIn, setTokenIn] = useState(props.initialInputAsset==='EURC'?'0xbEf5f6d51CB62b58e6A8f77868681825C6fe21c1':'0x3600000000000000000000000000000000000000')
  const [tokenOut, setTokenOut] = useState(props.initialInputAsset==='EURC'?'0x3600000000000000000000000000000000000000':'0xbEf5f6d51CB62b58e6A8f77868681825C6fe21c1')
  const [amount, setAmount] = useState('')
  const [quoted, setQuoted] = useState<{ quote: Quote; quoteToken: string; sufficientBalance?: boolean | null } | null>(null)
  const [status, setStatus] = useState<'idle' | 'quoting' | 'pending' | 'submitted' | 'successful'>('idle')
  const [catalogError, setCatalogError] = useState('')
  const [loadingTokens, setLoadingTokens] = useState(true)
  useEffect(()=>{
    props.onValueChange?.({total:arcPaymentTotalUsd(tokens),loading:loadingTokens})
  },[tokens,loadingTokens,catalogError,props.onValueChange])
  const fiat=usePocketSwapFiat(true)
 const reviewFiat=usePocketSwapFiat(true)
  const valuation=usePocketSelectorValuation()
  const displayTokens:Token[]=tokens.length?tokens:ARC_PAYMENT_ASSETS.map(asset=>({...asset,name:asset.symbol,balance:null,balanceStatus:loadingTokens?'loading':'unavailable'}))
  const pickerTokens=displayTokens.map(token=>({...token,holdingValueLabel:valuation?.('', 'USDC',arcPaymentValueUsd(token))}))
  const [quoteRefresh, setQuoteRefresh] = useState(0)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [now, setNow] = useState(Date.now())
  const storageKey = 'pocket:arc-mainnet:swap:' + (props.storageScope || props.email)
  const [pending, setPending] = useState<Pending | null>(() => { try { migratePocketOperations(props.email);const saved=JSON.parse(sessionStorage.getItem(storageKey) || 'null');return saved?.txHash||saved?.approvalCompleted?null:saved } catch { return null } })
  const busy = status === 'pending' || status === 'submitted'
  useEffect(() => { props.onBusyChange?.(busy || approvalBusy); return () => props.onBusyChange?.(false) }, [busy, approvalBusy, props.onBusyChange])
  const requestVersion = useRef(0)
  useEffect(() => () => { requestVersion.current++ }, [])
  const locked = useRef(false)
  const session = useRef<CircleEvmEmailSession | null>(null)
  const accessTokenReader=useRef(props.getAccessToken);accessTokenReader.current=props.getAccessToken
  const api = useCallback(async (body?: Record<string, unknown>, tokenAddress?: string) => {
    if(props.request)return props.request(body,tokenAddress)
    const accessToken = await accessTokenReader.current()
    if (!accessToken) throw new Error('Sign in again to use Arc swaps.')
    const response = await fetch(pocketApiUrl('/api/pocket/arc-swap' + (tokenAddress ? '?token=' + encodeURIComponent(tokenAddress) : '')), {
      method: body ? 'POST' : 'GET',
      headers: { authorization: 'Bearer ' + accessToken, ...(body ? { 'content-type': 'application/json' } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(15_000),
    })
    if (response.status === 404) throw new Error('Arc swaps are not available yet. Please try again shortly.')
    const data = await response.json().catch(() => { throw new Error('Swap service is temporarily unavailable. Try again shortly.') })
    if (!response.ok || !data.ok) throw Object.assign(new Error(typeof data.error === 'string' ? data.error : data.error?.message || 'Arc swap request failed.'),{submissionRejected:body?.action==='execute'&&[400,401,403,409,422].includes(response.status)})
    return data
  }, [props.request])
  const activePending = useRef(pending); activePending.current=pending
  useEffect(()=>{if(activePending.current)setReviewOpen(true)},[])
  const loadRunning=useRef(false),lastLoad=useRef(0),catalogRetry=useRef(0)
  const currentQuote=useRef(quoted);currentQuote.current=quoted
  const load = useCallback(async () => {
    if(loadRunning.current)return
    loadRunning.current=true;lastLoad.current=Date.now()
    setLoadingTokens(true); setCatalogError('')
    try {
      const data = await api(); setTokens(curatedArcPaymentTokens(data.tokens))
      if(!activePending.current&&!locked.current&&(!currentQuote.current||currentQuote.current.quote.expiresAt<=Date.now())){requestVersion.current++;setQuoted(null);setQuoteRefresh(n=>n+1)}
      if(data.pending && !activePending.current) {
        const record=readPocketOperations(props.email).find(r=>r.kind==='swap'&&r.pending.quote.id===data.pending.quote.id)
        if(record?.state==='awaiting_approval'&&!record.pending.txHash&&!record.pending.approvalCompleted&&!data.pending.txHash) {
          savePending(data.pending);setRecoveryState('awaiting_approval');setReviewOpen(true)
        } else if(!record||!['cancelled','not_submitted','completed','failed'].includes(record.state)){
          trackPocketOperation(props.email,'swap',data.pending,record?.state||'processing')
        }
      }
    } catch (reason) { setCatalogError((reason as Error).message) }
    finally { loadRunning.current=false;setLoadingTokens(false) }
  }, [api,props.email])
  useEffect(() => { if (props.enabled !== false) void load() }, [load, props.enabled])
  useEffect(()=>{
    if(props.enabled===false)return
    const resume=()=>{if(document.visibilityState!=='hidden'&&Date.now()-lastLoad.current>=30000)void load()}
    const unregister=registerPocketRefreshHandler(load)
    window.addEventListener('online',resume);document.addEventListener('visibilitychange',resume)
    return()=>{unregister();window.removeEventListener('online',resume);document.removeEventListener('visibilitychange',resume)}
  },[load,props.enabled])
  useEffect(()=>{
    if(loadingTokens||props.enabled===false||!visible)return
    const failed=!!catalogError||tokens.some(t=>t.balance==null&&t.balanceStatus!=='wallet_required')
    if(!failed){catalogRetry.current=0;return}
    if(catalogRetry.current>=1)return
    const timer=setTimeout(()=>{catalogRetry.current++;void load()},5000)
    return()=>clearTimeout(timer)
  },[catalogError,tokens,loadingTokens,visible,load,props.enabled])

  useEffect(()=>{
    const changed=()=>{
      const value=activePending.current;if(!value||locked.current)return
      const record=readPocketOperations(props.email).find(r=>r.kind==='swap'&&r.pending.quote.id===value.quote.id)
      if(record)applyResult(value,{status:record.state,...record.pending})
    }
    window.addEventListener(POCKET_OPERATIONS_UPDATED,changed)
    return()=>window.removeEventListener(POCKET_OPERATIONS_UPDATED,changed)
  },[props.email])

  useEffect(() => { if (!visible) return; setNow(Date.now()); const id = window.setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(id) }, [visible])
  function savePending(value: Pending | null, state?:'awaiting_approval'|'processing'|'completed'|'failed'|'cancelled'|'not_submitted') {
    activePending.current=value
    if(value){sessionStorage.setItem(storageKey,JSON.stringify(value));trackPocketOperation(props.email,'swap',value,state)}
    else sessionStorage.removeItem(storageKey)
    setPending(value)
  }
  function applyResult(value:Pending,result:any) {
    const next={...value,...(result.txHash?{txHash:result.txHash}:{})}
    if(['cancelled','not_submitted','completed','failed'].includes(result.status)) {
      // Clear the active ref before broadcasting the journal update.
      savePending(null);trackPocketOperation(props.email,'swap',{...next,...(result.amountOut?{amountOut:result.amountOut}:{})},result.status)
      setQuoted(null);setStatus('idle');setError('');setNotice('');setReviewOpen(false)
      if(result.status==='completed'){setAmount('');setCompleted({quote:value.quote,txHash:next.txHash,amountOut:result.amountOut})}
      else if(result.status==='failed'){setFailed(next)}
      // A cancelled, closed sheet returns to a clean editable form.
      void props.refresh().catch(()=>{});void load();return
    }
    const state=result.status==='awaiting_approval'&&!value.approvalCompleted?'awaiting_approval':'processing'
    setRecoveryState(state);savePending({...next,...(result.challengeId?{challengeId:result.challengeId}:{})},state)
  }
  function invalidate() { setReviewOpen(false); requestVersion.current++; setQuoted(null); setStatus('idle'); setError(''); setNotice('') }
  async function prepare() {
    if(!pending&&(!quoted||quoted.quote.expiresAt<=Date.now())){
      await getQuote()
      // Stop this activation so the updated amount is reviewed before approval.
      throw new Error('Review refreshed quote')
    }
    try {
      const wallet = await props.ensureWallet()
      if (!wallet) throw new Error('Open your Arc wallet to continue.')
      session.current = await props.getSession(wallet.address)
      if (session.current.wallet.blockchain !== 'ARC') throw new Error('Reconnect your Arc mainnet wallet.')
    } catch (reason) { setError((reason as Error).message); throw reason }
  }
  async function getQuote() {
    if (locked.current || activePending.current || document.visibilityState !== 'visible') return
    const version = ++requestVersion.current
    setStatus('quoting'); setError('')
    try {
      const data = await api({ action: 'quote', tokenIn, tokenOut, amount })
      if (version !== requestVersion.current) return
      setQuoted({ quote: data.quote, quoteToken: data.quoteToken, sufficientBalance: data.sufficientBalance })
      if (data.balanceStatus) setTokens(current => current.map(token => token.address.toLowerCase() === data.quote.tokenIn.address.toLowerCase() ? { ...token, balance: data.balance, balanceStatus: data.balanceStatus } : token))
      setStatus('idle');return true
    } catch (reason) {
      if (version !== requestVersion.current) return
      setError((reason as Error).message); setStatus('idle')
    }
  }
  const quoteRequest = useRef(getQuote); quoteRequest.current = getQuote
  const selectedInput = tokens.find(token => token.address.toLowerCase() === tokenIn.toLowerCase())
  useEffect(()=>{props.onInputAssetChange?.(selectedInput?.symbol||'')},[selectedInput?.symbol,props.onInputAssetChange])
  const selectedOutput = tokens.find(token => token.address.toLowerCase() === tokenOut.toLowerCase())
  const belowMinimum=belowSwapMinimum(selectedInput?.symbol??'',amount,selectedInput?.priceUSD)
  const amountValid = !belowMinimum&& !!selectedInput && /^\d+(?:\.\d+)?$/.test(amount) && amount.length <= 70 && /[1-9]/.test(amount) && (amount.split('.')[1]?.length ?? 0) <= selectedInput.decimals
  const insufficient = amountExceedsBalance(amount,selectedInput?.balance,selectedInput?.balanceStatus==='ok')
  const presets=usePocketAmountPresets({balance:selectedInput?.balanceStatus==='ok'?selectedInput.balance:null,decimals:selectedInput?.decimals??6,scope:[props.email,tokenIn,tokenOut].join(':'),value:amount,maxDisabled:loadingTokens,disabled:busy||approvalBusy||!!pending||!!catalogError,
    onChange:value=>{if(value===amount)return;invalidate();setAmount(value)},maximum:async()=>{
     const maximum=pocketPercentage(selectedInput!.balance!,selectedInput!.decimals,100)
     const data=await api({action:'quote',tokenIn,tokenOut,amount:maximum})
     if(data.sufficientBalance===true)return maximum
     if(data.balanceStatus==='ok'&&Number(data.balance)>0&&Number(data.balance)<Number(maximum)){
       const updated=await api({action:'quote',tokenIn,tokenOut,amount:data.balance})
       if(updated.sufficientBalance===true)return data.balance
     }
     throw Error(data.sufficientBalance===false?'Insufficient funds.':'Balance unavailable.')
   }})
  const pairReady = !!selectedInput && !!selectedOutput && tokenIn.toLowerCase() !== tokenOut.toLowerCase()
  useEffect(() => {
    if (pending || busy || approvalBusy) return
    requestVersion.current++
    if (!visible || props.enabled === false || !pairReady || !amountValid || catalogError) return
    if(quoted&&quoted.quote.amount===amount&&quoted.quote.tokenIn.address.toLowerCase()===tokenIn.toLowerCase()&&quoted.quote.tokenOut.address.toLowerCase()===tokenOut.toLowerCase())return
    setStatus('quoting')
    const timer = window.setTimeout(() => void quoteRequest.current(), POCKET_BRIDGE_QUOTE_DEBOUNCE_MS)
    // Starting approval clears the scheduled preview, but must not cancel the
    // explicit refresh already started by Continue. Input changes invalidate above.
    return () => { window.clearTimeout(timer) }
  }, [tokenIn, tokenOut, amount, pairReady, amountValid, insufficient, pending, busy, approvalBusy, catalogError, props.enabled, quoteRefresh, visible])

  async function discover(address: string): Promise<Token> { const data = await api(undefined, address); return data.token }
  function choose(token: Token, side: 'in' | 'out') {
    if (locked.current || approvalBusy || pending) return
    if(token.address.toLowerCase()===(side==='in'?tokenIn:tokenOut).toLowerCase())return
    invalidate(); setTokens(current => current.some(item => item.address.toLowerCase() === token.address.toLowerCase()) ? current : [...current, token])
    setAmount('')
    if(side==='in'){if(token.address.toLowerCase()===tokenOut.toLowerCase())setTokenOut(tokenIn);setTokenIn(token.address)}
    else {if(token.address.toLowerCase()===tokenIn.toLowerCase())setTokenIn(tokenOut);setTokenOut(token.address)}
  }
  const checking = useRef(false)
  const statusVersion = useRef(0)
  async function check(value: Pending, quiet = false) {
    if(checking.current)return
    checking.current=true
    if(!quiet)setCheckingStatus(true)
    try{await checkPending(value,quiet)}finally{checking.current=false;if(!quiet)setCheckingStatus(false)}
  }
  async function checkPending(value: Pending, quiet: boolean) {
    const version=statusVersion.current
    const active=session.current ?? (quiet?null:await props.getSession(value.walletAddress))
    if(active)session.current=active
    const result=await api({action:'status',quoteToken:value.quoteToken,txHash:value.txHash,...(active?{circleUserToken:active.userToken}:{})})
    if(version===statusVersion.current&&activePending.current?.quote.id===value.quote.id)applyResult(value,result)
  }
  async function cancelApproval(value:Pending) {
    statusVersion.current++
    const active=session.current??await props.getSession(value.walletAddress)
    session.current=active
    const result=await api({action:'cancel',quoteToken:value.quoteToken,txHash:value.txHash,circleUserToken:active.userToken})
    applyResult(value,result)
    if(!['cancelled','not_submitted','completed','failed'].includes(result.status))setNotice('Checking wallet status. This swap is still being tracked.')
  }
  async function closeReview() {
    const value=activePending.current
    if(!value){invalidate();setAmount('');setReviewOpen(false);setError('');return}
    if(value.txHash||value.approvalCompleted||recoveryState!=='awaiting_approval'){statusVersion.current++;savePending(null);invalidate();setAmount('');return}
    if(locked.current)return
    locked.current=true;setCheckingStatus(true)
    try{await cancelApproval(value)}catch{setError('Could not verify cancellation. We?ll keep checking automatically.')}
    finally{locked.current=false;setCheckingStatus(false)}
  }
  async function execute() {
    if(locked.current||activePending.current||!quoted||quoted.sufficientBalance!==true)return
    if(quoted.quote.expiresAt<=Date.now()){setNotice('Review the refreshed price and confirm again.');await getQuote();return}
    locked.current=true;setStatus('pending');setError('');setNotice('')
    const quote=quoted;let value:Pending|null=null
    beginPocketOperation(props.email,quote.quote.id)
    try {
      if(!session.current)throw Error('Unlock your Arc wallet before swapping.')
      value={...quote,walletAddress:session.current.wallet.address};savePending(value,'processing')
      const challenge=await api({action:'execute',quoteToken:quote.quoteToken,circleUserToken:session.current.userToken})
      if(!challenge.challengeId)throw Error('Checking wallet status before continuing.')
      value={...value,challengeId:challenge.challengeId};savePending(value,'awaiting_approval');setRecoveryState('awaiting_approval')
      const result=await executeCircleEvmEmailChallenge({session:session.current,challengeId:challenge.challengeId,approval:{asset:quote.quote.tokenIn.symbol,amount:quote.quote.amount,purpose:'swap'},timeoutMs:60_000,pendingMessage:'Check swap status before submitting another swap.'})
      value={...value,approvalCompleted:true,...(result.transactionHash?{txHash:result.transactionHash}:{})};savePending(value,'processing');setRecoveryState('processing')
      await check(value)
    }catch(reason){
      if(value&&isPocketApprovalCancelled(reason)) {
        try{await cancelApproval(value)}catch{savePending(value,'processing');setError('Approval closed. Checking whether the swap was submitted.');setRecoveryState('processing')}
      }else if(value&&!value.challengeId&&(reason as {submissionRejected?:boolean}).submissionRejected){
        applyResult(value,{status:'not_submitted'});setError((reason as Error).message)
      }else setError((reason as Error).message||'Could not check this swap.')
    }finally{locked.current=false;setStatus('idle');endPocketOperation(props.email,quote.quote.id)}
  }
  async function resumeSaved() {
    const value=activePending.current;if(!value||locked.current)return
    locked.current=true;setStatus('pending');setError('');setNotice('');beginPocketOperation(props.email,value.quote.id)
    try {
      const current=await props.getSession(value.walletAddress);session.current=current
      const checked=await api({action:'status',quoteToken:value.quoteToken,circleUserToken:current.userToken,txHash:value.txHash})
      if(!value.txHash&&!checked.txHash&&!value.approvalCompleted&&!checked.approvalCompleted&&checked.status==='awaiting_approval'&&checked.challengeId) {
        await approvePocketSigningRetry()
        if(activePending.current?.quote.id!==value.quote.id)return
        const result=await executeCircleEvmEmailChallenge({session:current,challengeId:checked.challengeId,approval:{asset:value.quote.tokenIn.symbol,amount:value.quote.amount,purpose:'swap'},timeoutMs:60_000})
        const next={...value,approvalCompleted:true,challengeId:checked.challengeId,...(result.transactionHash?{txHash:result.transactionHash}:{})}
        savePending(next,'processing');setRecoveryState('processing');await check(next)
      }else applyResult(value,checked)
    }catch(reason){
      if((reason as {retryDismissed?:boolean})?.retryDismissed)return
      if(isPocketApprovalCancelled(reason)){try{await cancelApproval(value)}catch{savePending(value,'processing');setError('Approval closed. Checking whether the swap was submitted.');setRecoveryState('processing')}}
      else setError((reason as Error).message)
    }finally{locked.current=false;setStatus('idle');endPocketOperation(props.email,value.quote.id)}
  }
  const recover = useRef(check); recover.current=check
  useEffect(()=>{
    if(!pending||!visible||props.enabled===false)return
    const update=()=>{if(activePending.current&&!locked.current&&navigator.onLine!==false)void recover.current(activePending.current!,true).catch(reason=>setError(reason.message||'Could not check this swap.'))}
    update();const timer=window.setInterval(update,recoveryState==='awaiting_approval'?15000:5000);window.addEventListener('online',update)
    return()=>{clearInterval(timer);window.removeEventListener('online',update)}
  },[pending?.quote.id,recoveryState,visible,props.enabled])
  const selected = tokens.find(token => token.address.toLowerCase() === tokenIn.toLowerCase())
  return <section className="pocket-keypad-layout">
    <div className="pocket-keypad-fields space-y-3">
      <PocketExchangeLayout insufficientFunds={insufficient||quoted?.sufficientBalance===false} inputLoading={presets.busy} onReverse={()=>{if(locked.current||approvalBusy||pending||!pairReady)return;invalidate();setAmount('');setTokenIn(tokenOut);setTokenOut(tokenIn)}} reverseDisabled={!pairReady||loadingTokens}
       source={<PocketArcTokenPicker allowDiscovery={false} preserveOrder clean label="Input Arc token" value={tokenIn} tokens={pickerTokens} excluded="" disabled={!tokens.length&&loadingTokens||!!catalogError||busy||approvalBusy||!!pending} discover={discover} onChange={token=>choose(token,'in')}/>}
       destination={<PocketArcTokenPicker allowDiscovery={false} preserveOrder clean label="Output Arc token" value={tokenOut} tokens={pickerTokens} excluded="" disabled={!tokens.length&&loadingTokens||!!catalogError||busy||approvalBusy||!!pending} discover={discover} onChange={token=>choose(token,'out')}/>}
       available={selected?.balance==null?<PocketBalanceRefresh lastKnown={selected&&props.displayBalance?.(selected.symbol)!=null?formatPocketDisplayAmount(props.displayBalance(selected.symbol)!)+' '+selected.symbol:undefined} loading={loadingTokens} failed={!!catalogError||['error','unavailable'].includes(selected?.balanceStatus||'')}/>:formatPocketDisplayAmount(selected.balance)+' '+selected.symbol}
       decimals={selected?.decimals??6} amount={amount} amountSymbol={selected?.symbol} amountLabel="Swap amount" onAmount={value=>{if(value===amount)return;invalidate();setAmount(value)}} disabled={busy||approvalBusy||!!pending||!!catalogError}
       availableEquivalent={selected?.balance==null?undefined:fiat('arc',selected.symbol,String(selected.balance),selected.priceUSD)} inputUsd={fiat('arc',selected?.symbol||'USDC',amount,selected?.priceUSD)} outputUsd={fiat('arc',selectedOutput?.symbol||'USDC',quoted?.quote.expectedOut||(Number(amount)>0?'NaN':'0'),selectedOutput?.priceUSD)} output={quoted?formatPocketDisplayAmount(quoted.quote.expectedOut):undefined} outputAsset={selectedOutput?.symbol} hideOutputAsset outputUnavailable={!!error||!!catalogError} loading={status==='quoting'||(amountValid&&pairReady&&!quoted&&!error&&!catalogError&&!pending)}
      />
      {selected?.balanceStatus === 'wallet_required' && <button type="button" onClick={() => void props.ensureWallet().then(() => load()).catch(reason => setError(reason.message))} className="text-xs font-bold text-blue-600">Open Arc wallet</button>}



      </div><div className="pocket-keypad-dock space-y-2">{!reviewOpen&&<PocketActionFeedback centered message={belowMinimum||error===SWAP_MINIMUM_MESSAGE?'Minimum amount is $1.00.':presets.error||(insufficient?'Insufficient funds.':catalogError?pocketPricingMessage(catalogError):error)}/>}<PocketFundingAction showHint={false} flow="swap" asset={belowMinimum||error===SWAP_MINIMUM_MESSAGE?null:insufficient||quoted?.sufficientBalance===false?(selected?.symbol||'USDC'):fundingShortfall(error,selected?.symbol||'USDC')} network="arc" locked={busy||approvalBusy||!!pending} onReturn={async()=>{await props.refresh();await load();invalidate();setQuoteRefresh(n=>n+1)}} onCancel={()=>{invalidate();setAmount('');setError('')}}><PocketSlideAction  approvalRequired={false} onApprovalBusyChange={setApprovalBusy} status={status === 'successful' ? 'successful' : busy ? status : 'idle'} disabled={belowMinimum||error===SWAP_MINIMUM_MESSAGE||presets.busy||loadingTokens||!catalogError&&!pending&&(!pairReady||!amountValid||insufficient||status==='quoting'||(!error&&(!quoted||quoted.sufficientBalance!==true)))} onPrepare={async()=>{}} onConfirm={() => {if(catalogError){void load();return}void (async()=>{setError('');if(!pending&&(!quoted||quoted.quote.expiresAt<=Date.now()+POCKET_SWAP_REVIEW_WINDOW_MS)){setQuoted(null);if(!await getQuote())return}setReviewOpen(true)})()}} labels={{ idle: 'Continue', disabled: 'Continue', pending: 'Preparing conversion', submitted: 'Confirming conversion', successful: 'Swapped' }} /></PocketFundingAction><PocketAmountKeypad presets={presets} value={amount} onChange={value=>{if(value===amount)return;invalidate();setAmount(value)}} decimals={selected?.decimals??6} disabled={busy||approvalBusy||!!pending||!!catalogError}/></div>
    {reviewOpen&&<PocketSwapConfirmationSheet conversionTerms={pending?undefined:quoted?JSON.stringify([props.email,quoted.quote.tokenIn.address,quoted.quote.tokenOut.address,quoted.quote.amount,quoted.quote.expectedOut,quoted.quote.minimumOut,quoted.quote.gasUsdc,quoted.quote.fees]):''} title={pending&&recoveryState!=='awaiting_approval'?'Processing conversion':'Confirm conversion'} busy={busy||approvalBusy||checkingStatus} onClose={()=>void closeReview()}>
      {(pending?.quote||quoted?.quote)&&(()=>{const q=(pending?.quote||quoted!.quote);return <>
        <PocketConfirmationDetails conversionAsset={q.tokenOut.symbol} preferEquivalent equivalent={reviewFiat('arc',q.tokenOut.symbol,q.expectedOut,tokens.find(t=>t.address.toLowerCase()===q.tokenOut.address.toLowerCase())?.priceUSD)} amount={formatPocketDisplayAmount(q.expectedOut)+' '+q.tokenOut.symbol} rows={[["Paid with",<PocketSwapPaidWith network="arc" amount={q.amount} symbol={q.tokenIn.symbol} price={tokens.find(t=>t.address.toLowerCase()===q.tokenIn.address.toLowerCase())?.priceUSD}/>],["Network","Arc"],["Network fee","Covered by Pocket"]]}/>
      </>})()}
      <PocketActionFeedback centered message={error||notice} status={!error} expired={!pending&&!!quoted&&quoted.quote.expiresAt<=now}/>
      {pending?<>
        <PocketSlideAction approvalRequired={false} onPrepare={async()=>{}} status={busy?'pending':recoveryState==='awaiting_approval'?'idle':'submitted'} disabled={busy||checkingStatus||recoveryState!=='awaiting_approval'} onConfirm={()=>void resumeSaved()} labels={{idle:'Confirm conversion',pending:'Confirming conversion',submitted:'Processing conversion'}}/>
        {recoveryState==='awaiting_approval'&&!busy&&<button type="button" className="w-full py-3 text-sm text-gray-500" disabled={checkingStatus} onClick={()=>void closeReview()}>{checkingStatus?'Cancelling':'Cancel swap'}</button>}
      </>:!quoted||quoted.quote.expiresAt<=now?<ConversionRefreshButton busy={status==='quoting'} refresh={getQuote}/>:<PocketSlideAction approvalRequired={false} onApprovalBusyChange={setApprovalBusy} onPrepare={prepare} onConfirm={()=>void execute()} status={busy?'pending':'idle'} disabled={quoted.sufficientBalance!==true||busy} labels={{idle:'Confirm conversion',disabled:'Insufficient balance',pending:'Confirming conversion'}}/>}
    </PocketSwapConfirmationSheet>}
    {failed&&<PocketExchangeProgressSheet title="Swap" state="failed" statusLabel="Conversion failed" amount={formatPocketDisplayAmount(failed.quote.amount)+' '+failed.quote.tokenIn.symbol} detailsRows={[["Network","Arc"],...(failed.txHash?[["Transaction",failed.txHash] as [string,string]]:[])]} onDone={()=>setFailed(null)}/>}
    {completed&&<PocketExchangeProgressSheet title="Swap" state="successful" statusLabel="Conversion successful" amount={completed.amountOut?formatPocketDisplayAmount(completed.amountOut)+' '+completed.quote.tokenOut.symbol:formatPocketDisplayAmount(completed.quote.amount)+' '+completed.quote.tokenIn.symbol} detailsRows={[["Paid with",formatPocketDisplayAmount(completed.quote.amount)+' '+completed.quote.tokenIn.symbol],["Network","Arc"],...(completed.txHash?[["Transaction",completed.txHash] as [string,string]]:[])]} onDone={()=>{setCompleted(null);setStatus('idle')}}/>}

  </section>
}
