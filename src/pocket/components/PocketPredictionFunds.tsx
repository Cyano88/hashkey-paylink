import {yearContract,longTermMarketsEnabled} from '../lib/yearContract'
import {useEffect,useRef,useState} from 'react'
import {QRCodeSVG} from 'qrcode.react'
import type {PredictionRow,PredictionValue} from '../hooks/usePocketPredictionValue'
import usePocketIdentity from '../hooks/usePocketIdentity'
import usePocketDisplayCurrency from '../hooks/usePocketDisplayCurrency'
import usePocketFxQuote from '../hooks/usePocketFxQuote'
import {pocketApiUrl} from '../lib/pocketRoutes'
import {formatPocketAssetAmount} from '../lib/pocketAmountDisplay'
import {pocketPredictionMoney,signedPredictionPnl} from '../lib/pocketPredictionMoney'
import PocketBottomSheet from './PocketBottomSheet'
import PocketAmountShimmer from './PocketAmountShimmer'
import PocketTransactionDetails from './PocketTransactionDetails'
import PocketPredictionCashWithdrawal from './PocketPredictionCashWithdrawal'
import PocketPredictionAssetIcon from './PocketPredictionAssetIcon'
import PocketWorldCashIcon from './PocketWorldCashIcon'
import PocketActivityReceipt from './PocketActivityReceipt'
import type {PocketActivityRow} from '../models/pocketActivity'
import {PocketPredictionListSkeleton} from './PocketPredictionLoading'
import {PocketSkeletonBar} from './PocketContentSkeletons'
import {assetNames,durationLabel} from './PocketMarketCards'
import {Copy,CheckCheck,Eye,EyeOff} from './PocketIcons'
import type {SolanaEmailSession} from '../../lib/circleSolanaEmailWallet'

function marketLabel(item:PredictionRow){
  if(item.kind==='deposit')return 'World cash deposit'
  const ticker=String(item.ticker||'')
  const title=String(item.title||'').trim()
  const tickerMatch=ticker.match(/^(?:WX)?(BTC|ANT|NVDA|ZEC|ETH|SOL|XRP|HYPE)(\d+)M/i)
  const titleAsset=title.match(/\b(bitcoin|btc|ethereum|eth|solana|sol|xrp|anthropic|ant|nvidia|nvda|zcash|zec|hyperliquid|hype)\b/i)?.[1]?.toUpperCase()
  const code=tickerMatch?.[1]?.toUpperCase()||({BITCOIN:'BTC',ETHEREUM:'ETH',SOLANA:'SOL',ANTHROPIC:'ANT',NVIDIA:'NVDA',ZCASH:'ZEC',HYPERLIQUID:'HYPE'} as Record<string,string>)[titleAsset||'']||titleAsset
  const contract=yearContract(ticker)

  const outcome=String(item.outcome||item.side||'').toLowerCase()
  const direction=/(?:^|_)(?:yes|up)(?:$|_)/.test(outcome)?'Up':/(?:^|_)(?:no|down)(?:$|_)/.test(outcome)?'Down':''
  if(contract)return (direction==='Up'?'Yes · ':direction==='Down'?'No · ':'')+contract.label
  if(!code)return title||'Prediction'
  const durationFromTitle=title.match(/(?:next\s*)?(\d+)\s*(?:m|min|mins|minute|minutes)\b/i)
  const hoursFromTitle=title.match(/(?:next\s*)?(\d+)\s*(?:h|hr|hrs|hour|hours)\b/i)
  const minutes=Number(tickerMatch?.[2]||durationFromTitle?.[1]||(hoursFromTitle?Number(hoursFromTitle[1])*60:0))
  const name=assetNames[code]||code
  return `${name}${direction?' '+direction:''}${minutes>0?' · '+durationLabel(minutes):''}`
}
function marketAsset(ticker?:string){const c=yearContract(ticker);if(c)return c.asset;const value=String(ticker||'').toUpperCase();return value==='USDC'?'USDC':value.match(/^(?:WX)?(BTC|ANT|NVDA|ZEC|ETH|SOL|XRP|HYPE)/i)?.[1]?.toUpperCase()||'BTC'}
export default function PocketPredictionFunds({onOpenPosition,onExploreMarkets,value,visible,toggle,getSolanaSession}:{onOpenPosition:(ticker:string)=>void;onExploreMarkets:()=>void;value:PredictionValue;visible:boolean;toggle:()=>void;getSolanaSession?:()=>Promise<SolanaEmailSession>}){
  const {address,usdc,cash,cashLoading,cashFailed,positions,openPnl,resolved,positionsLoading,positionsFailed,refreshPositions,refreshCash}=value
  const identity=usePocketIdentity()
  const displayCurrency=usePocketDisplayCurrency()
  const fx=usePocketFxQuote(1,displayCurrency!=='USDC',displayCurrency==='UGX'?'UGX':'NGN',true,'USDC')
  const reader=useRef(identity.getAccessToken)
  useEffect(()=>{reader.current=identity.getAccessToken},[identity.getAccessToken])
  const [activity,setActivity]=useState(false)
  const [result,setResult]=useState<{owner:string;items:PredictionRow[]|null;status:'loading'|'loaded'|'error';completeHistory?:boolean;volumeUsd?:number|null;marketsTraded?:number|null;realizedPnlUsd?:number|null}>()
  const [receive,setReceive]=useState(false)
  const [deposit,setDeposit]=useState(false)
  const [withdraw,setWithdraw]=useState(false)
  const [selectedReceipt,setSelectedReceipt]=useState<PocketActivityRow|null>(null)
  const [copyState,setCopyState]=useState('')
  useEffect(()=>{
    if(!address)return
    const request=new AbortController()
    const owner=address
    setResult(previous=>previous?.owner===owner?previous:{owner,items:null,status:'loading'})
    async function load(){
      setResult(previous=>previous?.owner===owner&&previous.status==='loaded'?previous:{owner,items:null,status:'loading'})
      try{
        const token=await reader.current()
        if(!token)throw Error()
        const r=await fetch(pocketApiUrl('/api/pocket/world/preview?view=activity&wallet='+encodeURIComponent(owner)),{headers:{authorization:'Bearer '+token},signal:request.signal,cache:'no-store'})
        if(!r.ok)throw Error()
        const data=await r.json()
        if(!Array.isArray(data.items))throw Error()
        if(!request.signal.aborted)setResult({owner,items:data.items,status:'loaded',completeHistory:data.completeHistory===true,volumeUsd:typeof data.volumeUsd==='number'?data.volumeUsd:null,marketsTraded:Number.isSafeInteger(data.marketsTraded)?data.marketsTraded:null,realizedPnlUsd:typeof data.realizedPnlUsd==='number'?data.realizedPnlUsd:null})
      }catch{if(!request.signal.aborted)setResult(previous=>previous?.owner===owner&&previous.status==='loaded'?previous:{owner,items:null,status:'error'})}
    }
    const refresh=()=>void load()
    void load();window.addEventListener('pocket:prediction-refresh',refresh)
    return ()=>{request.abort();window.removeEventListener('pocket:prediction-refresh',refresh)}
  },[address])
  const history=result?.owner===address?result:undefined
  const list=activity?(history?.status==='loading'||!history?undefined:history.items):value.items
  const missing=(!address&&resolved)||(activity?(history?.status==='error'||list===null):positionsFailed)
  function money(n:number){return pocketPredictionMoney(n,displayCurrency,fx.quote)??'Value unavailable'}
  function amount(n:number|null|undefined,symbol?:string){
    if(!visible)return String.fromCharCode(0x2022).repeat(4)
    if(typeof n==='number')return symbol?formatPocketAssetAmount(n,symbol)+' '+symbol:money(n)
    return n===null||(!address&&resolved)?'Unavailable':<PocketAmountShimmer label="Loading portfolio value" className="w-20"/>
  }
  function pnl(n:number|null|undefined){
    if(!visible)return String.fromCharCode(0x2022).repeat(4)
    if(typeof n==='number')return signedPredictionPnl(n,displayCurrency,fx.quote)
    return n===null||(!address&&resolved)?'Checking P&L':<PocketAmountShimmer label="Loading P&L" className="w-20"/>
  }
  function pnlValue(n:number|null|undefined){
    const shown=n
    const tone=typeof shown==='number'&&shown>0?'text-[#008858] dark:text-[#00df91]':typeof shown==='number'&&shown<0?'text-[#c6324c] dark:text-[#ff6680]':''
    return <span className={tone}>{pnl(n)}</span>
  }
  function cashToken(n:number|null|undefined){
    if(!visible)return String.fromCharCode(0x2022).repeat(4)
    if(typeof n!=='number')return cashLoading?<PocketAmountShimmer label="Loading World balance" className="w-20"/>:cashFailed||n==null?<span className="inline-flex items-center gap-2"><span>Balance unavailable</span><button type="button" onClick={refreshCash} className="font-semibold text-gray-900 underline underline-offset-2 dark:text-white">Retry</button></span>:'Unavailable'
    return (n>0&&n<0.01?'<0.01':n.toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:2}))+' CASH'
  }
  function activityAction(item:PredictionRow){
    if(item.result)return 'Settled · '+(item.result==='won'?'Won':'Lost')
    const kind=item.kind||String(item.side||'').split('_')[0]
    if(kind==='deposit')return item.status==='completed'?'Deposited':['submitted','started','processing','pending','awaiting_approval'].includes(item.status||'')?'Processing':'Not deposited'
    if(kind==='buy'&&['failed','not_submitted','cancelled','expired','rejected'].includes(item.status||''))return 'Not placed'
    if(kind==='buy'&&['submitted','started','processing','pending','awaiting_approval'].includes(item.status||''))return 'Confirming'
    if(kind==='sell'&&item.status==='failed')return 'Sale failed'
    return kind==='withdraw'?item.status==='completed'?'Withdrawn to Pocket':item.status==='not_submitted'?'Withdrawal not sent':item.status==='cancelled'?'Withdrawal cancelled':item.status==='failed'?'Withdrawal failed':['submitted','pending','processing','started'].includes(item.status||'')?'Withdrawing':'Withdrawal status unavailable':kind==='sell'?'Sold':kind==='buy'?'Placed':'Prediction'
  }
  function signedActivityAmount(item:PredictionRow){
    if(item.result==='won'){
      const totalWon=typeof item.usd==='number'&&Number.isFinite(item.usd)?Math.abs(item.usd):typeof item.costUsd==='number'&&Number.isFinite(item.costUsd)&&typeof item.pnlUsd==='number'&&Number.isFinite(item.pnlUsd)?Math.max(0,item.costUsd+item.pnlUsd):null
      return totalWon!==null?'+'+money(totalWon):'Payout unavailable'
    }
    if(item.result==='lost')return typeof item.pnlUsd==='number'?(item.pnlUsd<0?'−':'')+money(Math.abs(item.pnlUsd)):'P&L unavailable'
    const kind=item.kind||String(item.side||'').split('_')[0]
    if(['failed','not_submitted','expired','cancelled','rejected'].includes(item.status||''))return ''
    if(kind==='deposit')return item.status==='completed'&&item.receivedAmount?'+'+money(Number(item.receivedAmount)):''
    if(kind==='withdraw'&&item.status!=='completed')return ''
    if(kind==='withdraw'){
      const cashAmount=Number(item.amount)
      const amountUsd=typeof item.usd==='number'&&Number.isFinite(item.usd)?Math.abs(item.usd):Number.isFinite(cashAmount)&&cashAmount>0?cashAmount:null
      if(amountUsd!==null)return '−'+money(amountUsd)
      if(['failed','not_submitted','cancelled'].includes(item.status||''))return 'Not sent'
      return 'Checking'
    }
    if(kind==='buy'&&['submitted','started','processing','pending','awaiting_approval'].includes(item.status||''))return ''
    if(kind==='sell'&&item.status==='failed')return 'Not sold'
    if(typeof item.usd!=='number')return amount(item.usd)
    if(kind==='buy')return '−'+money(Math.abs(item.usd))
    if(kind==='sell'||kind==='withdraw')return '+'+money(Math.abs(item.usd))
    return money(item.usd)
  }
  function receiptRow(item:PredictionRow):PocketActivityRow{
    const kind=item.kind||String(item.side||'').split('_')[0]
    if(kind==='deposit')return {eventId:item.id,txHash:item.txHash||'',chain:'solana',payer:'',memo:'World cash deposit',amount:item.amount||'',assetSymbol:'USDC',ts:(item.time||0)*1000,source:'wallet-withdrawal',contextLabel:'World cash deposit',activityLabel:'World cash deposit',paycrestStatus:item.status||'processing',direction:'out',receivedAmount:item.receivedAmount,destinationAsset:'CASH',destination:'World balance',feeAmount:item.feeAmount,feeAsset:'SOL'}
    const withdrawal=kind==='withdraw'
    return {
      eventId:item.id,txHash:item.txHash||'',chain:item.chain||'solana',payer:'',memo:item.ticker||item.title||'',
      amount:item.result==='lost'&&typeof item.pnlUsd==='number'?String(Math.abs(item.pnlUsd)):item.result==='won'&&typeof item.usd==='number'?String(Math.abs(item.usd)):item.amount??(typeof item.usd==='number'?String(Math.abs(item.usd)):''),ts:(item.time||0)*1000,
      assetSymbol:withdrawal?'CASH':item.paymentAsset,source:withdrawal?'wallet-withdrawal':'prediction-order',contextLabel:withdrawal?'Prediction cash withdrawal':marketLabel(item),
      activityLabel:withdrawal?'Prediction cash withdrawal':kind==='sell'?'Prediction sale':marketLabel(item),paycrestStatus:item.status||(withdrawal?'pending':'completed'),direction:'out',predictionTicker:withdrawal?'WXBTC60M':item.ticker,predictionResult:item.result,predictionCostUsd:item.costUsd??undefined,predictionPnlUsd:item.pnlUsd??undefined,
      receivedAmount:item.receivedAmount,destinationAsset:item.destinationAsset,destination:item.destination||'Pocket Solana wallet',
      feeAmount:item.feeAmount,feeAsset:item.feeAsset,failureReason:item.failureReason,
    }
  }
  async function copy(){if(address)try{await navigator.clipboard.writeText(address);setCopyState('Copied')}catch{setCopyState('Could not copy address')}}
  return <section className="space-y-5">
    <div><p className="text-sm text-gray-600 dark:text-gray-400">Portfolio value</p><div className="flex items-center gap-2"><p className="text-3xl font-semibold tracking-tight tabular-nums">{value.total===null&&(!resolved||positions===undefined||cash===undefined)&&visible?<PocketAmountShimmer/>:amount(value.total)}</p>
      <button className="grid h-11 w-11 place-items-center" onClick={toggle} aria-label={visible?'Hide balances':'Show balances'}>{visible?<Eye className="h-4 w-4"/>:<EyeOff className="h-4 w-4"/>}</button></div></div>
    <PocketTransactionDetails rows={[['World balance',cashToken(cash)],['Open P&L',positionsFailed&&visible?'Refreshing…':pnlValue(openPnl)]]}/>
    {history?.status==='loading'&&<section role="status" aria-label="Loading prediction performance" aria-busy="true" className="overflow-hidden rounded-2xl bg-gray-50 dark:bg-white/[0.035]"><div className="grid grid-cols-3 divide-x divide-gray-200 dark:divide-neutral-800">{['Net P&L','Volume','Markets'].map(label=><div key={label} className="min-w-0 px-3 py-3"><PocketSkeletonBar className="h-3 w-14 max-w-full"/><PocketSkeletonBar className="mt-2 h-5 w-16 max-w-full"/></div>)}</div></section>}
    {history&&history.status==='loaded'&&history.completeHistory===true&&<section aria-label="Prediction performance" className="overflow-hidden rounded-2xl bg-gray-50 dark:bg-white/[0.035]"><div className="grid grid-cols-3 divide-x divide-gray-200 dark:divide-neutral-800">{[
      {label:'Net P&L',value:!positionsFailed&&typeof history.realizedPnlUsd==='number'&&typeof openPnl==='number'?history.realizedPnlUsd+openPnl:null,pnl:true},
      {label:'Volume',value:history.volumeUsd,pnl:false},
      {label:'Markets',value:history.marketsTraded,pnl:false},
    ].map(item=><div key={item.label} className="min-w-0 px-3 py-3"><p className="truncate text-[11px] text-gray-500 dark:text-gray-400">{item.label}</p><p className={'mt-1 truncate text-sm font-semibold tabular-nums '+(item.pnl&&typeof item.value==='number'?(item.value>0?'text-emerald-700 dark:text-emerald-300':item.value<0?'text-rose-700 dark:text-rose-300':''):'')}>{typeof item.value==='number'?item.pnl?((item.value>0?'+':item.value<0?'−':'')+money(Math.abs(item.value))):item.label==='Markets'?String(item.value):money(item.value):item.pnl&&positionsLoading?<PocketAmountShimmer label="Loading net P&L" className="w-16"/>:'Unavailable'}</p></div> )}</div></section>}
    <a href="https://world.xyz/leaderboard" target="_blank" rel="noreferrer" className="inline-flex min-h-10 items-center text-sm font-medium text-gray-600 dark:text-gray-300">View World global leaderboard</a>
    <div className="grid grid-cols-2 gap-3"><button type="button" disabled={!address||typeof usdc!=='number'||!getSolanaSession} className="pocket-cta-primary w-full" onClick={()=>usdc!==undefined&&usdc>=0.5?setDeposit(true):setReceive(true)}>Deposit</button><button type="button" disabled={!address||typeof cash!=='number'||cash<0.5||!getSolanaSession} className="pocket-cta-secondary w-full" onClick={()=>setWithdraw(true)}>Withdraw</button></div>
    <div className="flex gap-2" aria-label="Portfolio views">{['Positions','Activity'].map((label,i)=><button key={label} aria-pressed={activity===Boolean(i)} onClick={()=>setActivity(Boolean(i))} className={'min-h-11 rounded-full px-4 text-sm font-semibold '+(activity===Boolean(i)?'bg-gray-950 text-white dark:bg-white dark:text-gray-950':'bg-gray-100 dark:bg-neutral-900')}>{label}</button>)}</div>
    {list?.length?<ul className="divide-y divide-gray-100 dark:divide-neutral-800">{list.map(item=>{
      const resultTone=item.result==='won'?'text-[#008858] dark:text-[#00df91]':item.result==='lost'?'text-[#c6324c] dark:text-[#ff6680]':''
      const action=activity?activityAction(item):item.result?'Settled · '+(item.result==='won'?'Won':'Lost'):'Open position'
      const value=activity?visible?signedActivityAmount(item):'••••':<span className="flex flex-col items-end"><span className="text-gray-950 dark:text-white">{amount(item.usd)}</span><span className="mt-0.5 text-xs">{positionsFailed&&visible?'Refreshing…':pnl(item.pnlUsd)}</span></span>
      const pnlTone=positionsFailed||!visible?'text-gray-500 dark:text-gray-400':typeof item.pnlUsd==='number'&&item.pnlUsd>0?'text-[#008858] dark:text-[#00df91]':typeof item.pnlUsd==='number'&&item.pnlUsd<0?'text-[#c6324c] dark:text-[#ff6680]':''
      const withdrawalTone=item.status==='completed'?'text-gray-950 dark:text-white':['failed','not_submitted','cancelled'].includes(item.status||'')?'text-rose-700 dark:text-rose-300':'text-gray-500 dark:text-gray-400'
      const activityTone=!activity||!visible?'':item.result?resultTone:item.kind==='withdraw'?withdrawalTone:(item.kind==='buy'||item.side.startsWith('buy_')?'text-gray-950 dark:text-white':pnlTone)
      return <li key={item.id} className="flex min-h-[76px] items-center justify-between gap-3 py-3" role={activity?'button':undefined} tabIndex={activity?0:undefined} aria-label={activity?'View receipt for '+marketLabel(item):undefined} onClick={activity?()=>setSelectedReceipt(receiptRow(item)):undefined} onKeyDown={activity?event=>{if(event.key==='Enter'||event.key===' '){event.preventDefault();setSelectedReceipt(receiptRow(item))}}:undefined}><div className="flex min-w-0 items-center gap-3">{activity&&(item.kind==='deposit'||item.kind==='withdraw'||item.side.startsWith('withdraw'))?<PocketWorldCashIcon className="h-9 w-9 shrink-0"/>:<PocketPredictionAssetIcon asset={marketAsset(item.ticker)} size={36}/>}<div className="min-w-0"><p className="truncate text-sm font-semibold">{marketLabel(item)}</p><p className={'text-xs '+(activityTone||'text-gray-500 dark:text-gray-400')}>{action}{activity&&item.time?' · '+new Date(item.time*1000).toLocaleDateString():''}</p>{!activity&&(yearContract(item.ticker)?longTermMarketsEnabled&&Date.now()<1798750800000:item.sellable)&&item.ticker&&<button type="button" className="mt-1 min-h-9 text-xs font-semibold text-blue-700 dark:text-blue-300" onClick={()=>onOpenPosition(item.ticker!)}>Open market</button>}</div></div><span className={'shrink-0 text-right text-sm font-semibold tabular-nums '+(activity?(item.result?resultTone:item.kind==='withdraw'?'text-gray-950 dark:text-white':item.kind==='buy'||item.side.startsWith('buy_')?'text-gray-950 dark:text-white':pnlTone):pnlTone||'text-gray-950 dark:text-white')}>{activity&&(item.kind==='withdraw'||item.side.startsWith('withdraw'))&&value==='Not sent'?'':value}</span></li>
    })}</ul>:list?.length===0?<div className="py-6 text-center text-sm text-gray-500">{activity?'No recent activity':<><p>No open positions</p><button type="button" className="pocket-cta-secondary mt-4 w-full" onClick={onExploreMarkets}>Explore markets</button></>}</div>:missing?<div role="status" className="py-6 text-center text-sm text-gray-500">Couldn't load {activity?'activity.':'positions.'}<button type="button" className="ml-2 font-semibold text-gray-900 underline underline-offset-2 dark:text-white" onClick={()=>activity?window.dispatchEvent(new Event('pocket:prediction-refresh')):refreshPositions()}>Try again</button></div>:<PocketPredictionListSkeleton label={activity?'Loading activity':'Loading positions'}/>}
    {selectedReceipt&&<PocketActivityReceipt row={selectedReceipt} onClose={()=>setSelectedReceipt(null)}/>}
    {receive&&address&&<PocketBottomSheet title="Deposit USDC" swipeToClose showCloseButton={false} onClose={()=>{setReceive(false);setCopyState('')}}>
      <div className="text-center"><h2 className="mb-5 text-base font-medium">Receive Solana USDC</h2><p className="mb-3 text-sm">Receive at least 0.50 USDC here. Then tap Deposit to convert it to World CASH. Keep SOL for network fees.</p>
      <div className="mx-auto w-fit rounded-[24px] bg-white p-4"><QRCodeSVG value={address} size={200}/></div>
      <p className="mt-5 select-all break-all text-sm font-normal leading-5">{address}</p>
      <p className="mt-3 text-xs text-gray-500 dark:text-gray-400">Only send USDC on Solana to this address.</p>
      {copyState&&copyState!=='Copied'&&<p role="status">{copyState}</p>}
      <button className="pocket-cta-primary mt-5 w-full" onClick={()=>void copy()}>{copyState==='Copied'?<CheckCheck className="h-4 w-4"/>:<Copy className="h-4 w-4"/>}{copyState==='Copied'?'Copied':'Copy deposit address'}</button></div>
    </PocketBottomSheet>}
    {deposit&&address&&getSolanaSession&&<PocketPredictionCashWithdrawal deposit cashAvailable={usdc??0} getAccessToken={identity.getAccessToken} getSolanaSession={getSolanaSession} onClose={()=>{setDeposit(false);window.dispatchEvent(new Event('pocket:prediction-refresh'))}} onComplete={()=>{window.dispatchEvent(new Event('pocket:prediction-refresh'))}}/>}
    {withdraw&&address&&getSolanaSession&&<PocketPredictionCashWithdrawal cashAvailable={cash||0} getAccessToken={identity.getAccessToken} getSolanaSession={getSolanaSession} onClose={()=>{setWithdraw(false);window.dispatchEvent(new Event('pocket:prediction-refresh'))}} onComplete={()=>{window.dispatchEvent(new Event('pocket:prediction-refresh'))}}/>}
  </section>
}
