import { TrendingUp } from './PocketIcons'
import PocketTransactionSheet from './PocketTransactionSheet'
import PocketStockNetwork from './PocketStockNetwork'
import {WorldReceiptUnits} from './PocketWorldReceipt'
import type {ReactNode} from 'react'
import {assertStockSettlement} from '../lib/pocketStockSettlement'
import {belowSwapMinimum,SWAP_MINIMUM_MESSAGE} from '../lib/pocketSwapMinimum'
import {MoneyText,MoneyAmount} from '../../components/MoneyText'
import PocketBottomSheet from './PocketBottomSheet'
import {readStockReceipt,cachedStockReceived} from '../lib/pocketStockReceipt'
import {cacheConfirmedPocketActivity} from '../lib/pocketActivityCache'
import {pocketSwapResultActivity} from '../lib/pocketSwapResultActivity'
import PocketBalanceRefresh from './PocketBalanceRefresh'
import {POCKET_SWAP_REVIEW_WINDOW_MS} from '../lib/pocketSwapReviewWindow'
import usePocketAmountPresets from '../hooks/usePocketAmountPresets'
import {pocketPercentage} from '../lib/pocketAmountPresets'
import PocketActionFeedback from './PocketActionFeedback'
import {isPocketApprovalCancelled} from '../lib/pocketApprovalCancelled'
import {formatUnits,parseUnits,parseAbi,parseEventLogs,type Hex} from 'viem'
import {formatPocketQuoteAmount} from '../lib/pocketQuoteAmount'
import {stockSaleReimbursement,sponsoredSwapOutput,sponsoredSwapFee,type SponsoredSwapReview} from '../lib/pocketSponsoredSwap'
import PocketSwapPaidWith from './PocketSwapPaidWith'
import usePocketSwapFiat from '../hooks/usePocketSwapFiat'
import usePocketPageVisible from '../hooks/usePocketPageVisible'
import {formatPocketSwapAmount} from '../lib/pocketSwapDisplay'
import PocketExchangeLayout from './PocketExchangeLayout'
import PocketSlideAction from './PocketSlideAction'
import { ConversionRefreshButton } from './PocketConversionReview'
import PocketSwapConfirmationSheet from './PocketSwapConfirmationSheet'
import PocketAmountKeypad, { pocketAmountKeyDown } from './PocketAmountKeypad'
import PocketAmountShimmer from './PocketAmountShimmer'
import PocketConfirmationDetails from './PocketConfirmationDetails'
import PocketExchangeProgressSheet from './PocketExchangeProgressSheet'
import PocketFundingAction from './PocketFundingAction'
import {fundingShortfall,amountExceedsBalance} from '../lib/pocketFundingShortfall'
import { useEffect, useRef, useState } from 'react'
import type usePocketStockWallet from '../hooks/usePocketStockWallet'
import usePocketIdentity from '../hooks/usePocketIdentity'
import { stockSwapRequest } from '../api/pocketStockSwapClient'
import { swapAssets, stockUsdc, type StockSwapQuote } from '../lib/pocketXStocksSwap'
import PocketArcTokenPicker, { type ArcPickerToken } from './PocketArcTokenPicker'
import { stockPickerTokens } from '../lib/pocketStockPickerTokens'
import { formatStockQuantity } from '../lib/pocketStockDisplay'
import { stockQuantity, stockAssets } from '../lib/pocketXStocksWallet'
import { PocketSkeletonBar } from './PocketContentSkeletons'
import PocketStockTradeProgress, { type StockTradeProgress } from './PocketStockTradeProgress'
import { stockSubmissionError, type StockTradeStage, type StockPending } from '../lib/pocketStockSubmission'
import PocketStockWalletActions from './PocketStockWalletActions'

const card = 'rounded-[24px] border border-gray-100 bg-white p-5 dark:border-[#262626] dark:bg-[#121212]'
const field = 'mt-2 min-h-12 w-full rounded-xl bg-gray-100 px-3 text-xs outline-none dark:bg-white/10'
const button = 'pocket-cta-primary w-full'
export default function PocketStockTrade({ wallet, initialAsset, initialMode = 'buy', fixedOutputAsset, swapRequest = stockSwapRequest, investment = false, nativeSwap = false, onBusyChange, onDone, onInputAssetChange, initialInputAsset, initialOutputAsset }: { initialOutputAsset?:string;initialInputAsset?:string;onInputAssetChange?:(asset:string)=>void; nativeSwap?:boolean; investment?:boolean; onBusyChange?:(busy:boolean)=>void; onDone?:()=>void; fixedOutputAsset?:string; swapRequest?:typeof stockSwapRequest; wallet: ReturnType<typeof usePocketStockWallet>; initialAsset?: string; initialMode?: 'buy' | 'sell' | 'swap' }) {
 const fiat=usePocketSwapFiat(true)
 const reviewFiat=usePocketSwapFiat(true)
  const { getAccessToken, email } = usePocketIdentity()
  const visible=usePocketPageVisible()
  const [mode, setMode] = useState(initialMode)
  const [investmentReview,setInvestmentReview]=useState(false)
  const [priceUpdated,setPriceUpdated]=useState(false)
  const [swapReviewOpen,setSwapReviewOpen]=useState(false)
  const [resultState,setResult]=useState<{paid:string;fee:string;serviceFee?:string;feeAsset?:string;hash:string;at:number;received?:string;inputAmount:string;outputAddress:string;outputSymbol:string;outputDecimals:number;sponsored:boolean}|null>(null)
  const result=resultState?{...resultState,received:resultState.received||cachedStockReceived(resultState.hash,wallet.address,resultState.outputAddress,resultState.outputDecimals)}:null
  const [stock, setStock] = useState(stockAssets.some(a => a.symbol === initialAsset) ? initialAsset! : 'NVDAx')
  const [from, setFrom] = useState(fixedOutputAsset?.toLowerCase()===stockUsdc.address.toLowerCase()?stockAssets[0].address:(nativeSwap?swapAssets.find(a=>a.symbol===initialInputAsset)?.address:undefined)||stockUsdc.address)
  const inputSymbol=swapAssets.find(asset=>asset.address===from)?.symbol||''
  useEffect(()=>{onInputAssetChange?.(inputSymbol)},[inputSymbol,onInputAssetChange])
  const [to, setTo] = useState(nativeSwap ? (swapAssets.find(a=>a.symbol===initialOutputAsset&&a.address!==from)?.address??(from==='native'?stockUsdc.address:'native')) : swapAssets.find(a=>a.address.toLowerCase()===fixedOutputAsset?.toLowerCase())?.address||stockAssets.find(a => a.symbol === 'NVDAx')!.address)
  const [amount, setAmount] = useState('')
  const [swapResultAmount,setSwapResultAmount]=useState('')
  const [review, setReview] = useState<{ key: string; revision: number; quote: StockSwapQuote; quoteToken: string; sponsorship?:SponsoredSwapReview } | null>(null)
  const [quoting, setQuoting] = useState(false)
  const [revision, setRevision] = useState(0)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const watchingTrade = useRef(false)
  const executionFailed = useRef(false)
  const watchedAttempt = useRef<StockPending | null>(null)
  const [reconnectWallet, setReconnectWallet] = useState(false)
  const [progress, setProgress] = useState<StockTradeProgress>({stage:'idle',prepared:false,submitted:false})
  const [now, setNow] = useState(Date.now())
  const chosen = stockAssets.find(a => a.symbol === stock)!
  const tokenIn = mode === 'buy' ? stockUsdc : mode === 'sell' ? chosen : swapAssets.find(a => a.address === from)!
  const tokenOut = mode === 'buy' ? chosen : mode === 'sell' ? stockUsdc : swapAssets.find(a => a.address === to)!
  const requestQuote:typeof stockSwapRequest=async (token,body,options)=>{
    const response=await swapRequest(token,body,options)
    if(investment)assertStockSettlement(response.quote,mode,chosen.address)
    return response
  }
  useEffect(()=>{
    if(!investment||progress.stage!=='completed'||!result?.hash)return
    let cancelled=false
    void readStockReceipt(result.hash as Hex).then(async receipt=>{
      if(receipt.status!=='success'||receipt.transactionHash.toLowerCase()!==result.hash.toLowerCase())return
      const logs=parseEventLogs({abi:parseAbi(['event Transfer(address indexed from,address indexed to,uint256 value)']),logs:receipt.logs.filter(l=>l.address.toLowerCase()===result.outputAddress.toLowerCase())})
      const units=logs.reduce((n,l)=>n+(l.args.to.toLowerCase()===wallet.address?.toLowerCase()?l.args.value:0n)-(l.args.from.toLowerCase()===wallet.address?.toLowerCase()?l.args.value:0n),0n)
      if(units>0n&&!cancelled)setResult(previous=>previous?.hash===result.hash?{...previous,received:formatUnits(units,result.outputDecimals)}:previous)
    }).catch(()=>{})
    return()=>{cancelled=true}
  },[investment,progress.stage,result?.hash,chosen.address,mode,wallet.address])
  useEffect(()=>{
    if(!nativeSwap||progress.stage!=='completed'||!result?.hash||!wallet.address||!result.feeAsset)return
    cacheConfirmedPocketActivity(email,pocketSwapResultActivity({network:'xlayer',id:result.hash,wallet:wallet.address,from:result.feeAsset,to:result.outputSymbol,amount:result.inputAmount,amountOut:result.received,txHash:result.hash,status:'completed',createdAt:result.at}))
  },[nativeSwap,progress.stage,result?.hash,result?.received,email,wallet.address])
  const requestKey = [wallet.address, tokenIn.address, tokenOut.address, amount.trim()].join(':')
  const current = review?.key === requestKey ? review : null
  const quoteVersion=useRef(0),liveKey=useRef(requestKey);liveKey.current=requestKey
  const belowMinimum=nativeSwap&&belowSwapMinimum(tokenIn.symbol,amount,current?.quote.inputUsdPrice)
  const validAmount = !belowMinimum&& /^(?:0|[1-9]\d*)(?:\.\d+)?$/.test(amount.trim()) && Number(amount) > 0 && amount.length <= 80
  useEffect(() => { if (!busy && !reconnectWallet) { executionFailed.current=false; setError('') } }, [requestKey])
  useEffect(() => {
    const expected = watchedAttempt.current
    const pending = wallet.pending
    if (!expected || !pending || expected.key !== pending.key || expected.id !== pending.id || (!!expected.hash && expected.hash !== pending.hash) || expected.kind !== pending.kind) return
    if (watchingTrade.current && wallet.pending?.kind === 'trade' && wallet.pending.status === 'confirmed') {
      watchingTrade.current = false
      if(pending.hash)setResult(previous=>previous?{...previous,hash:pending.hash}:previous)
      setSwapReviewOpen(false);setProgress({stage:'completed',prepared:true,submitted:true});setReview(null);setAmount('');setError('')
    } else if (watchingTrade.current && wallet.pending?.status === 'failed') {
      watchingTrade.current = false
      setProgress(previous=>({...previous,stage:'failed'}));setError(pending.hash?'The transaction reverted. Your trade did not complete.':'The trade was not sent. Review the amount to try again.')
    }
    else if (watchingTrade.current && !busy && wallet.pending?.kind === 'approval' && wallet.pending.status === 'confirmed') {
      watchingTrade.current = false
      setProgress({stage:'idle',prepared:false,submitted:false});setReview(null);setRevision(n=>n+1)
      executionFailed.current=true
      setError(nativeSwap?'Token approval completed. The swap has not been sent. Review the updated amount to continue.':'Approval completed. Your stock trade has not been submitted. Review the updated estimate to continue.')
    }
  }, [wallet.pending?.key,wallet.pending?.id,wallet.pending?.hash,wallet.pending?.kind,wallet.pending?.status,busy])
  useEffect(() => {
    let cancelled = false
    const controller=new AbortController()
    const version=++quoteVersion.current
    setQuoting(false)
    if (!visible || !wallet.address || !validAmount || tokenIn.address === tokenOut.address || busy || wallet.uncertain || wallet.pending?.status === 'pending') return
    if(current?.revision===revision)return
    setQuoting(true);if(nativeSwap&&!executionFailed.current)setError('')
    const timer = window.setTimeout(async () => {
      try {
        const response = await requestQuote(getAccessToken, { action: 'quote', wallet: wallet.address!, tokenIn: tokenIn.address, tokenOut: tokenOut.address, amount: amount.trim() },{signal:controller.signal})
        if (!cancelled&&version===quoteVersion.current) { setNow(Date.now()); setReview({ ...response, key: requestKey, revision }) }
      } catch (e) { if (!cancelled&&version===quoteVersion.current) { setReview(null); if(!executionFailed.current)setError(e instanceof Error ? e.message : 'Amount unavailable.') } }
      finally { if (!cancelled&&version===quoteVersion.current) setQuoting(false) }
    }, 300)
    return () => { cancelled = true; controller.abort(); window.clearTimeout(timer) }
  }, [requestKey, revision, busy, wallet.uncertain, wallet.pending?.status, visible])
  useEffect(() => {
    if(!visible)return
    setNow(Date.now())
    const timer = window.setInterval(() => setNow(Date.now()), 1000)
    return () => { window.clearInterval(timer) }
  }, [visible])
  useEffect(() => {
    const reconnect = () => { if (document.visibilityState === 'visible'&&!current&&!quoting&&!busy) setRevision(n => n + 1) }
    window.addEventListener('online', reconnect)
    return () => window.removeEventListener('online', reconnect)
  }, [current,quoting,busy])
  const tokens = stockPickerTokens(wallet.displaySnapshot || wallet.snapshot,{includeUsdt:true,includeUsde:nativeSwap,includeUsdg:nativeSwap}).filter(t=>!nativeSwap || ['USDC','USDT','USDe','USDG','OKB'].includes(t.symbol))
  const fundingAsset=(current?.sponsorship&&!stockSaleReimbursement(current.quote)&&amountExceedsBalance(formatUnits(BigInt(current.sponsorship.totalUnits),current.quote.decimalsIn),tokens.find(t=>t.address===tokenIn.address)?.balance,!wallet.balanceStale&&!wallet.balanceError)?tokenIn.symbol:null)||fundingShortfall(error,tokenIn.symbol)||(amountExceedsBalance(amount,tokens.find(t=>t.address===tokenIn.address)?.balance,!wallet.balanceStale&&!wallet.balanceError)?tokenIn.symbol:null)
  const swapPresets=usePocketAmountPresets({balance:wallet.balanceStale||wallet.balanceError?null:tokens.find(t=>t.address===tokenIn.address)?.balance,decimals:tokens.find(t=>t.address===tokenIn.address)?.decimals??6,scope:[wallet.address,tokenIn.address,tokenOut.address].join(':'),value:amount,disabled:!nativeSwap||busy||wallet.busy||wallet.uncertain||wallet.pending?.status==='pending'||progress.stage==='confirming',
    onChange:value=>{if(value===amount)return;setSwapReviewOpen(false);setReview(null);setError('');setAmount(value);setProgress({stage:'idle',prepared:false,submitted:false})},
    maximum:async()=>{const available=tokens.find(t=>t.address===tokenIn.address)!.balance!;const response=await requestQuote(getAccessToken,{action:'quote',max:'true',wallet:wallet.address!,tokenIn:tokenIn.address,tokenOut:tokenOut.address,amount:pocketPercentage(available,tokens.find(t=>t.address===tokenIn.address)?.decimals??6,100)});if(!response.quote.amount||!/^\d+(?:\.\d+)?$/.test(response.quote.amount))throw Error('Amount unavailable. Try Max again.');return response.quote.amount}})
  const picker = (label: string, value: string, excluded: string, stocksOnly: boolean, change: (token: ArcPickerToken) => void) => <PocketArcTokenPicker label={label} value={value} excluded={excluded} tokens={stocksOnly ? tokens.filter(t => stockAssets.some(a => a.address === t.address)) : tokens} disabled={busy || wallet.busy || (nativeSwap && (wallet.uncertain || wallet.pending?.status==='pending' || progress.stage==='confirming'))} networkLabel="X Layer" clean initialLimit={100} balancesLoading={wallet.balanceBusy||(!wallet.displaySnapshot&&!wallet.snapshot&&!wallet.error)} onChange={change} discover={async () => { throw Error('This contract is not in the supported XStocks list.') }} />
  const refreshExpiredQuote = async (reviewWindowMs=0) => {
    if(!current||Math.min(current.quote.expiresAt,current.sponsorship?.expiresAt??Infinity)<=Date.now()+reviewWindowMs){
      const version=++quoteVersion.current,key=requestKey
      setQuoting(true);setError('')
      try{const response=await requestQuote(getAccessToken,{action:'quote',wallet:wallet.address!,tokenIn:tokenIn.address,tokenOut:tokenOut.address,amount:amount.trim()});if(version===quoteVersion.current&&liveKey.current===key){setNow(Date.now());setReview({...response,key,revision});return true}}
      catch{if(version===quoteVersion.current&&liveKey.current===key){if(nativeSwap)setReview(null);setError('Price temporarily unavailable. Try again.')}}
      finally{if(version===quoteVersion.current&&liveKey.current===key)setQuoting(false)}
      return false
    }
    return true
  }
  const continueInvestment = async () => {
    if(!current||busy||quoting)return
    if(await refreshExpiredQuote(POCKET_SWAP_REVIEW_WINDOW_MS)){setPriceUpdated(false);setInvestmentReview(true)}
  }
  const confirm = async () => {
    if (!current || busy || quoting) return
    if(Math.min(current.quote.expiresAt,current.sponsorship?.expiresAt??Infinity)<=Date.now()){
      const refreshed=await refreshExpiredQuote()
      if(investment)setPriceUpdated(refreshed)
      return
    }
    if(investment){
      try{assertStockSettlement(current.quote,mode,chosen.address)}
      catch{setInvestmentReview(false);setReview(null);setError('This quote changed. Review a new USDC price.');return}
    }
    if(nativeSwap)setSwapResultAmount(formatPocketSwapAmount(amount.trim(),tokenIn.symbol)+' '+tokenIn.symbol)
    if(investment||nativeSwap)setResult({serviceFee:current.quote.serviceFee?formatUnits(BigInt(current.quote.serviceFee.amountUnits),current.quote.decimalsIn):undefined,feeAsset:tokenIn.symbol,inputAmount:amount,outputAddress:tokenOut.address,outputSymbol:tokenOut.symbol,outputDecimals:current.quote.decimalsOut,sponsored:!!current.sponsorship,paid:formatPocketSwapAmount(amount,tokenIn.symbol)+' '+tokenIn.symbol,fee:current.sponsorship?sponsoredSwapFee(current.quote,current.sponsorship):formatStockQuantity(current.quote.gasFee)+' OKB',hash:'',at:Date.now()})
    watchedAttempt.current = null
    executionFailed.current = false
    setBusy(true); setError(''); setReconnectWallet(false); watchingTrade.current = true
    const onProgress = (stage: StockTradeStage) => {
      setProgress(previous => ({stage,prepared:stage==='preparing'?false:previous.prepared || ['processing','confirming','completed'].includes(stage),submitted:stage==='preparing'?false:previous.submitted || ['confirming','completed'].includes(stage)}))
      if(stage==='completed'){watchingTrade.current=false;setSwapReviewOpen(false);setReview(null);setAmount('')}
    }
    try { const hash=await wallet.trade(current.quote, current.quoteToken, onProgress, attempt => { watchedAttempt.current = attempt; if((investment||nativeSwap)&&attempt.kind==='trade')setResult(previous=>previous?{...previous,hash:attempt.hash}:previous) },current.sponsorship,nativeSwap===true);if(hash&&(investment||nativeSwap))setResult(previous=>previous?{...previous,hash}:previous) }
    catch (e) { if(isPocketApprovalCancelled(e)&&!((e as {transactionPending?:boolean})?.transactionPending)&&!wallet.uncertain&&!watchedAttempt.current){watchingTrade.current=false;setSwapReviewOpen(false);setInvestmentReview(false);setError('Approval cancelled.');setProgress({stage:'idle',prepared:false,submitted:false});return} executionFailed.current=true; if(!(e as {transactionPending?:boolean})?.transactionPending)watchingTrade.current=false;const failure=stockSubmissionError(e);setReconnectWallet(!!failure.reconnectWallet || !!(e as {reconnectWallet?:boolean})?.reconnectWallet);setError((e as {transactionPending?:boolean})?.transactionPending ? '' : (nativeSwap&&(e as {approvalCompleted?:boolean})?.approvalCompleted?'Token approval completed. The swap has not been sent. ':'')+failure.message);if(!(e as {transactionPending?:boolean})?.transactionPending)setReview(null);setProgress(previous=>({...previous,stage:(e as {transactionPending?:boolean})?.transactionPending?'confirming':'failed'})) }
    finally { setBusy(false) }
  }
  const busyCallback=useRef(onBusyChange);busyCallback.current=onBusyChange
  useEffect(()=>{busyCallback.current?.(busy || wallet.busy)},[busy,wallet.busy])
  useEffect(()=>()=>busyCallback.current?.(false),[])
  if (!wallet.address) return <PocketStockWalletActions wallet={wallet} view="receive" />
  if (nativeSwap) {
    const locked = busy || wallet.busy || wallet.uncertain || wallet.pending?.status==='pending' || progress.stage==='confirming'
    const precision = tokens.find(t=>t.address===tokenIn.address)?.decimals??6
    const retryPrice=error!==SWAP_MINIMUM_MESSAGE&&!!error&&!current&&validAmount&&!fundingAsset&&!locked
    const changeAmount=(value:string)=>{setSwapReviewOpen(false);setAmount(value);setProgress({stage:'idle',prepared:false,submitted:false})}
    return <div className="pocket-keypad-layout"><div className="pocket-keypad-fields space-y-4">
      <PocketExchangeLayout insufficientFunds={!!fundingAsset} inputLoading={swapPresets.busy} onReverse={()=>{if(locked)return;setReview(null);setError('');setFrom(to);setTo(from);changeAmount('')}} source={picker('From asset',from,'',false,t=>{setFrom(t.address);if(t.address===to)setTo(from);changeAmount('')})} destination={picker('To asset',to,'',false,t=>{setTo(t.address);if(t.address===from)setFrom(to);changeAmount('')})} available={tokens.find(t=>t.address===tokenIn.address)?.balance==null?<PocketBalanceRefresh loading={wallet.balanceBusy} failed={!!wallet.balanceError}/>:formatPocketSwapAmount(tokens.find(t=>t.address===tokenIn.address)!.balance!,tokenIn.symbol)+' '+tokenIn.symbol} amount={amount} amountSymbol={tokenIn.symbol} onAmount={changeAmount} amountLabel={'Amount in '+tokenIn.symbol} decimals={precision} disabled={locked} output={current?formatPocketSwapAmount(sponsoredSwapOutput(current.quote,current.sponsorship),tokenOut.symbol):undefined} availableEquivalent={tokens.find(t=>t.address===tokenIn.address)?.balance==null?undefined:fiat('xlayer',tokenIn.symbol,String(tokens.find(t=>t.address===tokenIn.address)?.balance),current?.quote.inputUsdPrice)} inputUsd={fiat('xlayer',tokenIn.symbol,amount,current?.quote.inputUsdPrice)} outputUsd={fiat('xlayer',tokenOut.symbol,current?.quote.expectedOut||(Number(amount)>0?'NaN':'0'),current?.quote.outputUsdPrice)} outputAsset={tokenOut.symbol} hideOutputAsset loading={quoting}/>

      {reconnectWallet&&<button type="button" className="min-h-11 w-full text-sm font-medium" onClick={()=>window.location.reload()}>Reload Pocket</button>}
      </div><div className="pocket-keypad-dock">
      {!swapReviewOpen&&!quoting&&<PocketActionFeedback centered message={belowMinimum||error===SWAP_MINIMUM_MESSAGE?'Minimum amount is $1.00.':swapPresets.error||(fundingAsset?'Insufficient funds.':error)}/>}
      <PocketFundingAction showHint={false} flow="swap" asset={belowMinimum||error===SWAP_MINIMUM_MESSAGE?null:fundingAsset} network="xlayer" address={wallet.address} locked={locked} onReturn={async()=>{await wallet.refresh();setError('');setReview(null);setRevision(n=>n+1)}} onCancel={()=>changeAmount('')}>
        <PocketSlideAction approvalRequired={false} onPrepare={async()=>{}} status={locked?'pending':'idle'} disabled={belowMinimum||swapPresets.busy||reconnectWallet||locked||quoting||(!current&&!retryPrice)||Boolean(fundingAsset)} onConfirm={()=>{void refreshExpiredQuote(POCKET_SWAP_REVIEW_WINDOW_MS).then(ready=>{if(ready)setSwapReviewOpen(true)})}} labels={{idle:'Continue',disabled:'Continue',pending:progress.stage==='approving'?'Approving':'Processing conversion',successful:'Conversion successful'}}/>
      </PocketFundingAction>
      <PocketAmountKeypad presets={swapPresets} value={amount} onChange={changeAmount} decimals={precision} disabled={locked}/></div>


      {swapReviewOpen&&progress.stage!=='completed'&&<PocketSwapConfirmationSheet conversionTerms={locked?undefined:current?JSON.stringify([requestKey,current.quote.owner,current.quote.spender,current.quote.amountUnits,current.quote.expectedOut,current.quote.minimumOutUnits,current.quote.gasFee,current.quote.serviceFee,current.quote.positiveSlippageFee,current.sponsorship?.feeToken,current.sponsorship?.feeUnits,current.sponsorship?.totalUnits]):''} title="Confirm conversion"  busy={locked} onClose={()=>{setSwapReviewOpen(false);setError('');if(!watchedAttempt.current&&!wallet.uncertain&&!progress.submitted){quoteVersion.current++;setAmount('');setReview(null)}}}>
        {current&&<><PocketConfirmationDetails conversionAsset={tokenOut.symbol} preferEquivalent amount={formatPocketSwapAmount(sponsoredSwapOutput(current.quote,current.sponsorship),tokenOut.symbol)+' '+tokenOut.symbol} equivalent={reviewFiat('xlayer',tokenOut.symbol,sponsoredSwapOutput(current.quote,current.sponsorship),current.quote.outputUsdPrice)} rows={[["Paid with",<PocketSwapPaidWith network="xlayer" amount={amount} symbol={tokenIn.symbol} price={current.quote.inputUsdPrice}/>],["Network","X Layer"],["Fee",<PocketSwapPaidWith network="xlayer" amount={current.sponsorship?formatUnits(BigInt(current.sponsorship.feeUnits),current.quote.decimalsIn):current.quote.gasFee} symbol={current.sponsorship?tokenIn.symbol:'OKB'} price={current.sponsorship||tokenIn.symbol==='OKB'?current.quote.inputUsdPrice:undefined}/>],...(tokenIn.symbol==='OKB'&&!current.sponsorship?[["Total",<PocketSwapPaidWith network="xlayer" amount={formatUnits(parseUnits(amount,18)+parseUnits(current.quote.gasFee,18),18)} symbol="OKB" price={current.quote.inputUsdPrice}/>] as [string,React.ReactNode]]:[])]}/>
        </>}
        <PocketActionFeedback centered message={error} status={locked} expired={!locked&&!!current&&Math.min(current.quote.expiresAt,current.sponsorship?.expiresAt??Infinity)<=now}/>
        {reconnectWallet?<button type="button" className="pocket-cta-primary w-full" onClick={()=>window.location.reload()}>Reload Pocket</button>:!locked&&(!current||Math.min(current.quote.expiresAt,current.sponsorship?.expiresAt??Infinity)<=now)?<ConversionRefreshButton busy={quoting} refresh={()=>refreshExpiredQuote(POCKET_SWAP_REVIEW_WINDOW_MS)}/>:<PocketSlideAction approvalRequired={false} onPrepare={async()=>{}} onConfirm={()=>void confirm()} status={locked?'pending':'idle'} disabled={locked||quoting||!current||!!fundingAsset||reconnectWallet} labels={{idle:'Confirm conversion',pending:progress.stage==='approving'?'Approving':'Processing conversion'}}/>}

      </PocketSwapConfirmationSheet>}
      {progress.stage==='completed'&&<PocketExchangeProgressSheet title="Swap" state="successful" statusLabel="Conversion successful" amount={swapResultAmount} detailsRows={[["Paid with",result?.paid||swapResultAmount],["Network","X Layer"],...(result?.fee?[["Fee",result.fee] as [string,string]]:[]),...(result?.hash?[["Transaction",result.hash] as [string,string]]:[])]} onDone={()=>{setReview(null);setAmount('');setResult(null);setError('');setProgress({stage:'idle',prepared:false,submitted:false});void wallet.refresh().catch(()=>{})}}/>}
    </div>
  }
  if (investment) {
    const available = tokens.find(t=>t.address===tokenIn.address)?.balance
    const precision = mode==='buy'?(tokenIn.address==='native'?18:6):Math.min(18,(wallet.snapshot||wallet.displaySnapshot)?.holdings.find(h=>h.asset.address.toLowerCase()===tokenIn.address.toLowerCase())?.decimals ?? 6)
    const locked = busy || wallet.busy || wallet.uncertain || wallet.pending?.status==='pending'
    const displayedAmount=amount.length>12?formatPocketSwapAmount(amount,tokenIn.symbol):amount
    const changeAmount = (next:string) => {if(locked)return;setAmount(next);setInvestmentReview(false);setProgress({stage:'idle',prepared:false,submitted:false})}
    const selectMax=async()=>{
      if(locked||available==null||wallet.balanceStale||wallet.balanceError)return
      if(mode==='sell'){changeAmount(String(available));return}
      const version=++quoteVersion.current,key=requestKey
      setQuoting(true);setError('');setReview(null)
      try{
        const response=await requestQuote(getAccessToken,{action:'quote',max:'true',wallet:wallet.address!,tokenIn:tokenIn.address,tokenOut:tokenOut.address,amount:String(available)})
        if(version!==quoteVersion.current||liveKey.current!==key)return
        if(!response.quote.amount||!/^\d+(?:\.\d+)?$/.test(response.quote.amount))throw Error('Amount unavailable. Try Max again.')
        changeAmount(response.quote.amount)
        setReview({...response,key:[wallet.address,tokenIn.address,tokenOut.address,response.quote.amount].join(':'),revision});setNow(Date.now())
      }catch(e){if(version===quoteVersion.current&&liveKey.current===key)setError(e instanceof Error?e.message:'Amount unavailable.')}
      finally{if(version===quoteVersion.current)setQuoting(false)}
    }
    const failedTrade=progress.stage==='failed'&&watchedAttempt.current?.kind==='trade'&&!!watchedAttempt.current.hash&&wallet.pending?.status==='failed'&&wallet.pending.key===watchedAttempt.current.key&&wallet.pending.id===watchedAttempt.current.id&&wallet.pending.hash===watchedAttempt.current.hash
    const belowFee=error==='This amount is too small to cover the network fee.'
    const retryQuote=!current&&validAmount&&!!error&&!reconnectWallet&&!belowFee
    const retryPrice=()=>{setError('');setRevision(n=>n+1)}
    const stockLabel=failedTrade?(mode==='buy'?'Purchase failed':'Sale failed'):(mode==='buy'?'Stock purchased':'Stock sold')
    const costText=(v:string)=><span className="tabular-nums">{v}</span>
    const stockIcon=<img src={chosen.icon} alt={chosen.symbol} className="h-full w-full rounded-full object-contain"/>
    const units=(value:string,symbol:string)=>symbol==='USDC'?<WorldReceiptUnits amount={value} symbol="USDC"/>:<span className="tabular-nums [overflow-wrap:anywhere]">{value} {symbol}</span>
    if(progress.stage==='completed'||failedTrade){
      const actual=!failedTrade&&result?.received?units(result.received,result.outputSymbol):null
      const rows:Array<[string,ReactNode]>=[]
      const sold=!failedTrade&&mode==='sell'&&result?.inputAmount?result.inputAmount:undefined
      if(sold){if(actual)rows.push(['Received',actual])}
      else if(result?.inputAmount)rows.push([failedTrade?'Requested':'Paid with',units(result.inputAmount,tokenIn.symbol)])
      if(result?.fee&&!failedTrade)rows.push([result.sponsored?'Network cost':'Est. network cost',costText(result.fee)])
      if(!failedTrade&&result?.serviceFee)rows.push(['Service fee',costText(result.serviceFee+' '+(result.feeAsset||tokenIn.symbol))])
      rows.push(['Network','X Layer'])
      if(result?.at)rows.push(['Date',new Date(result.at).toLocaleString()])
      if(result?.hash)rows.push(['Transaction',result.hash])
      return <PocketTransactionSheet stockTrade title={chosen.symbol} headerIcon={<TrendingUp/>} detailsHeroIcon={stockIcon}
        state={failedTrade?'failed':'successful'} statusLabel={stockLabel}
        amountContent={actual||undefined} detailsAmountContent={sold?'Sold '+sold:!failedTrade&&result?.received?result.received:undefined} detailsReceipt detailsDoneLabel="Done" detailsRows={rows}
        detail={!failedTrade&&!actual?'Check Activity for the confirmed amount.':undefined}
        footer={!failedTrade?<PocketStockNetwork/>:undefined} onDone={()=>{setInvestmentReview(false);setReview(null);setAmount('');setResult(null);setError('');setProgress({stage:'idle',prepared:false,submitted:false});void wallet.refresh().catch(()=>{});onDone?.()}}/>
    }
    return <PocketBottomSheet title={mode==='sell'?'Sell stock':'Buy stock'} swipeToClose showCloseButton={false} dismissOnBackdrop={false} onBack={investmentReview?()=>{setInvestmentReview(false);setError('')}:undefined} dismissible={!locked} onClose={()=>onDone?.()}><div data-stock-entry className="flex flex-col gap-3 text-gray-950 dark:text-white">
      {!locked&&<button className="sr-only focus:not-sr-only" type="button" onClick={()=>onDone?.()}>Close</button>}
      <h2 className="flex items-center justify-center gap-2 text-sm font-semibold"><span className="h-6 w-6">{stockIcon}</span>{chosen.symbol}</h2>
      {investmentReview ? <>
        <PocketConfirmationDetails amount={amount} amountContent={units(amount,tokenIn.symbol)} rows={[
          ['Estimated receipt',current?units(formatPocketSwapAmount(sponsoredSwapOutput(current.quote,current.sponsorship),tokenOut.symbol),tokenOut.symbol):quoting?<PocketAmountShimmer label="Updating estimate"/>:'Unavailable'],
          ...(current?.quote.serviceFee?[['Service fee',costText(formatUnits(BigInt(current.quote.serviceFee.amountUnits),current.quote.decimalsIn)+' '+tokenIn.symbol)] as [string,ReactNode]]:[]),
          ['Est. network cost',current?costText(current.sponsorship?sponsoredSwapFee(current.quote,current.sponsorship):formatStockQuantity(current.quote.gasFee)+' OKB'):quoting?<PocketAmountShimmer label="Updating network fee"/>:'Unavailable'],
        ]}/>
        {current&&<details className="text-xs leading-5 text-gray-500 dark:text-gray-400">
          <summary className="cursor-pointer">Trade details</summary>
          <p>Minimum received <MoneyAmount currency={tokenOut.symbol} amount={formatPocketSwapAmount(sponsoredSwapOutput(current.quote,current.sponsorship,true),tokenOut.symbol)}/></p>
          <p>Slippage 0.5%</p>
          {current.quote.serviceFee&&<p>The service fee is included in your purchase amount. {current.quote.serviceFee.providerBps===5?'Pocket receives 0.20%; OKX receives 0.05%.':'Pocket receives 0.25%.'}</p>}
          {current.quote.positiveSlippageFee&&<p>Price improvement above the estimate may be retained by OKX, capped at {current.quote.positiveSlippageFee.capPercent}% of output.</p>}
        </details>}
        {!fundingAsset&&!quoting&&(error&&!/approval.*expired|cancelled/i.test(error)?<p role="alert" className="pocket-bank-payment-error">{error}</p>:<PocketActionFeedback centered message={error} expired={/approval.*expired/i.test(error)}/>)}
        {priceUpdated&&!error&&!quoting&&!locked&&<p role="status" className="text-center text-sm">Price updated. Review the amounts and confirm.</p>}
        <div className="pocket-bank-progress"><PocketSlideAction approvalRequired={false} onPrepare={async()=>{}} status={locked?'pending':'idle'} loadingContent={quoting} disabled={reconnectWallet||locked||quoting||(!current&&!retryQuote)||Boolean(fundingAsset)} onConfirm={()=>retryQuote?retryPrice():void confirm()} labels={{idle:retryQuote?'Continue':mode==='buy'?'Confirm purchase':'Confirm sale',disabled:quoting?'Updating estimate':mode==='buy'?'Confirm purchase':'Confirm sale',pending:'Confirming'}}/></div>

      </> : <><div className="space-y-4">
        <div className="flex min-h-11 items-center justify-between gap-3 text-sm">
          <span className="text-gray-600 dark:text-gray-400">{mode==='buy'?'Stock Cash available':'Available'}</span>
          <span className="inline-flex items-center gap-1.5 font-semibold tabular-nums">{mode==='buy'&&<img src="/brand/usdc-circle-logo.png" alt="USDC" className="h-5 w-5 rounded-full object-contain grayscale contrast-200 dark:invert"/>}{available==null?<PocketBalanceRefresh loading={wallet.balanceBusy} failed={!!wallet.balanceError}/>:formatPocketSwapAmount(available,tokenIn.symbol)+(mode==='sell'?' '+tokenIn.symbol:'')}</span>
        </div>
        <div className="py-3 text-center"><p className="text-xs text-gray-500 dark:text-gray-400">{mode==='buy'?'Amount to invest':'Shares to sell'}</p><input aria-label="Amount" inputMode="none" autoComplete="off" title={amount} readOnly value={displayedAmount} placeholder="0.00" disabled={locked} onKeyDown={event=>pocketAmountKeyDown(event,amount,changeAmount,precision)} onChange={()=>{}} className="mt-3 w-full bg-transparent text-center text-4xl font-semibold tabular-nums outline-none"/><p className="mt-2 text-sm text-gray-600 dark:text-gray-400">{mode==='buy'?'Stock Cash':tokenIn.symbol}</p></div>
      {wallet.uncertain && <p role="alert" className="pocket-bank-payment-error">Check your pending trade in Activity before trading again.</p>}
      {reconnectWallet&&<button type="button" onClick={()=>window.location.reload()} className="min-h-11 w-full text-sm font-medium">Reload Pocket</button>}
      </div><div className="space-y-3">
        <PocketAmountKeypad value={amount} onChange={changeAmount} decimals={precision} disabled={locked} presets={{busy:quoting,disabled:locked||available==null||wallet.balanceStale||!!wallet.balanceError||Number(available)<=0,error:"",clearError:()=>{},select:percent=>{if(locked||available==null||wallet.balanceStale||wallet.balanceError)return;if(percent===100)void selectMax();else changeAmount(pocketPercentage(available,precision,percent))}}}/>
      {!fundingAsset&&!quoting&&(error&&!/approval.*expired|cancelled/i.test(error)?<p role="alert" className="pocket-bank-payment-error">{error}</p>:<PocketActionFeedback centered message={error} expired={/approval.*expired/i.test(error)}/>)}
        <PocketFundingAction flow="swap" asset={fundingAsset} network="xlayer" address={wallet.address} locked={locked} onReturn={async()=>{await wallet.refresh();setError('');setReview(null);setRevision(n=>n+1)}} onCancel={()=>changeAmount('')}><button type="button" className="pocket-cta-primary pocket-bank-progress w-full" aria-busy={quoting} disabled={reconnectWallet||locked||!validAmount||quoting||(!current&&!retryQuote)||Boolean(fundingAsset)} onClick={()=>retryQuote?retryPrice():void continueInvestment()}><span>{belowFee?'Increase amount':'Continue'}</span></button></PocketFundingAction>
      </div>
      </>}
      {investmentReview&&reconnectWallet&&<div>
      {reconnectWallet&&<button type="button" onClick={()=>window.location.reload()} className="min-h-11 w-full text-sm font-medium">Reload Pocket</button>}
      </div>}

    </div></PocketBottomSheet>
  }
  return <section className={card}>
    {initialMode !== 'swap' && <div className="mb-5 grid grid-cols-2 gap-2">{(['buy', 'sell'] as const).map(value => <button key={value} type="button" disabled={busy || wallet.pending?.status==='pending'} aria-pressed={mode === value} onClick={() => setMode(value)} className={'min-h-10 rounded-full text-xs font-bold ' + (mode === value ? 'bg-gray-950 text-white dark:bg-black dark:text-white' : 'text-gray-400')}>{value === 'buy' ? 'Buy' : 'Sell'}</button>)}</div>}
      {mode !== 'swap' ? <div className="mb-4"><p className="mb-2 text-xs text-gray-500">Stock</p>{picker('Select stock', chosen.address, '', true, t => setStock(t.symbol))}</div> : <div className="mb-4 grid grid-cols-2 gap-3">
        <div><p className="mb-2 text-xs text-gray-500">From</p>{picker('From asset', from, to, false, t => setFrom(t.address))}</div>
        <div><p className="mb-2 text-xs text-gray-500">To</p>{fixedOutputAsset?<p className="py-3 text-sm font-semibold">{tokenOut.symbol}</p>:picker('To asset', to, from, false, t => setTo(t.address))}</div>
      </div>}
      <p className="mb-2 text-[11px] text-gray-400">Available: {tokens.find(t => t.address === tokenIn.address)?.balance == null ? <PocketBalanceRefresh loading={wallet.balanceBusy} failed={!!wallet.balanceError}/> : formatPocketSwapAmount(tokens.find(t => t.address === tokenIn.address)!.balance!,tokenIn.symbol)} {tokenIn.symbol}</p>
      <label className="mb-2 block text-[11px] text-gray-400">Amount in {tokenIn.symbol}<input className={field} disabled={busy} inputMode="decimal" value={amount} onChange={e => {setAmount(e.target.value);if(!busy)setProgress({stage:'idle',prepared:false,submitted:false})}} placeholder="0.00" /></label>
      <div aria-live="polite" className={(current || quoting ? "mb-3 " : "") + "space-y-1 text-[11px] leading-5 text-gray-400"}>
        {current ? <>
          <p className="text-sm font-semibold leading-6 text-gray-700 dark:text-gray-200">Est. <MoneyAmount currency={tokenOut.symbol} amount={formatPocketSwapAmount(sponsoredSwapOutput(current.quote,current.sponsorship),tokenOut.symbol)}/></p>
          <details><summary className="cursor-pointer">Fees - about {formatStockQuantity(current.quote.gasFee)} OKB network</summary>
            <p>Minimum <MoneyAmount currency={tokenOut.symbol} amount={formatPocketSwapAmount(sponsoredSwapOutput(current.quote,current.sponsorship,true),tokenOut.symbol)}/> - 0.5% slippage</p>
            {current.quote.positiveSlippageFee && <p>OKX retains price improvement above the expected amount, capped at {current.quote.positiveSlippageFee.capPercent}% of output.</p>}
          </details>
        </> : quoting ? <div role="status" aria-label="Getting estimate" className="space-y-2 py-1"><PocketSkeletonBar className="h-3 w-36" /><PocketSkeletonBar className="h-2.5 w-24" /></div> : null}
      </div>
      <PocketStockTradeProgress progress={progress} />
      <PocketFundingAction flow="swap" asset={fundingAsset} network="xlayer" address={wallet.address} locked={busy||wallet.busy||wallet.uncertain||wallet.pending?.status==='pending'} onReturn={async()=>{await wallet.refresh();setError('');setReview(null);setRevision(n=>n+1)}} onCancel={()=>{setAmount('');setReview(null);setError('')}}><button type="button" className={button} disabled={reconnectWallet || busy || quoting || !current || wallet.busy || wallet.uncertain || wallet.pending?.status === 'pending'} onClick={confirm}>{progress.stage === 'completed' ? 'Completed' : progress.stage === 'processing' || progress.stage === 'confirming' ? 'Processing...' : wallet.pending?.status === 'pending' ? 'Confirming...' : mode === 'buy' ? 'Buy ' + tokenOut.symbol : mode === 'sell' ? 'Sell ' + tokenIn.symbol : 'Swap ' + tokenIn.symbol + ' for ' + tokenOut.symbol}</button></PocketFundingAction>
    {wallet.uncertain && !busy && !wallet.busy && <p role="alert" className="mt-4 text-xs text-amber-600">Check your pending trade in Activity before trading again.</p>}
    {reconnectWallet && <button type="button" onClick={() => window.location.reload()} className="mt-3 min-h-11 w-full text-xs font-bold">Reload Pocket</button>}
    {!fundingAsset&&!quoting&&<PocketActionFeedback centered message={error}/> }
  </section>
}
