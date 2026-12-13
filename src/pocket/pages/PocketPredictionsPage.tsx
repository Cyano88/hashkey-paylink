import {useCallback,useState} from 'react'
import {useNavigate,useSearchParams} from 'react-router-dom'
import PocketRouteShell from '../components/PocketRouteShell'
import PocketFlowHeader from '../components/PocketFlowHeader'
import PocketBitcoinPrediction, {MarketExpiredError, MarketQuoteError} from '../components/PocketBitcoinPrediction'
import usePocketIdentity from '../hooks/usePocketIdentity'
import usePocketWalletController from '../controllers/usePocketWalletController'
import type {SolanaEmailSession} from '../../lib/circleSolanaEmailWallet'
import {POCKET_BASE_PATH, POCKET_ROUTES, pocketApiUrl} from '../lib/pocketRoutes'

import usePocketPredictionValue from '../hooks/usePocketPredictionValue'
import {PortfolioBag} from '../components/PocketIcons'
import PocketPoweredByWorld from '../components/PocketPoweredByWorld'
import PocketMarketCards,{assetNames} from '../components/PocketMarketCards'
import PocketPredictionFunds from '../components/PocketPredictionFunds'
import usePocketDisplayCurrency from '../hooks/usePocketDisplayCurrency'
import usePocketFxQuote from '../hooks/usePocketFxQuote'
import {pocketPredictionMoney} from '../lib/pocketPredictionMoney'
import PocketAmountShimmer from '../components/PocketAmountShimmer'
export default function PocketPredictionsPage({funds=false}:{funds?:boolean}){
  const [params,setParams]=useSearchParams()
  const ticker=params.get('market')||''
  const series=ticker.split('-')[0]
  const asset=series.match(/^WX(BTC|ETH|SOL|HYPE|XRP)[1-9][0-9]*M$/)?.[1]||''
  const name=assetNames[asset] || asset
  const filter=Number(params.get('duration'))||0
  const [visible,setVisible]=useState(()=>localStorage.getItem('pocket.balanceVisible')!=='false')
  function toggle(){localStorage.setItem('pocket.balanceVisible',String(!visible));setVisible(!visible)}
  const value=usePocketPredictionValue({enabled:true,includeCash:true,refreshMs:funds||Boolean(asset)?30000:60000})
  const currency=usePocketDisplayCurrency()
  const portfolioFx=usePocketFxQuote(1,currency!=='USDC',currency==='UGX'?'UGX':'NGN',true)
  const amount=!visible?String.fromCharCode(0x2022).repeat(4):value.total===null?<PocketAmountShimmer label="Loading portfolio value" className="w-20"/>:pocketPredictionMoney(value.total,currency,portfolioFx.quote)??'—'
  const navigate=useNavigate(), {authenticated,email,getAccessToken}=usePocketIdentity()
  const walletController=usePocketWalletController({authenticated,email,getAccessToken})
  const solanaSessionFor=useCallback((address:string)=>()=>walletController.getSolanaSession(address) as unknown as Promise<SolanaEmailSession>,[walletController])
  const read=useCallback(async(query:{ticker:string;side:'up'|'down';units:string}|null,signal:AbortSignal)=>{
    const token=await getAccessToken()
    if(!token)throw Error('Sign in to Pocket.')
    const search='?'+new URLSearchParams({series,...(query??{}),...(query&&value.address?{wallet:value.address}:{})})
    const result=await fetch(pocketApiUrl('/api/pocket/world/preview'+search),{
      signal,cache:'no-store',headers:{authorization:'Bearer '+token},
    })
    if(result.status===409)throw new MarketExpiredError()
    if(result.status===422){
      const code=(await result.json().catch(()=>null))?.code
      if(code==='amount_too_small')throw new MarketQuoteError('This amount is below the current market minimum. Enter a larger amount.')
      if(code==='route_not_found')throw new MarketQuoteError('There is no quote for this amount right now. Change the amount or choose another market.')
    }
    if(!result.ok)throw Error('Market preview unavailable.')
    const data=await result.json()
    if(typeof data.ticker!=='string')throw Error('Market preview unavailable.')
    if(query&&data.ticker!==query.ticker)throw new MarketExpiredError()
    return data
  },[getAccessToken,series,ticker,value.address])
  const open=(path:string)=>navigate(POCKET_BASE_PATH+path)
  return <PocketRouteShell active="services" refreshEnabled={false} onSelect={tab=>open(tab==='profile'?POCKET_ROUTES.profile:tab==='services'?POCKET_ROUTES.services:POCKET_ROUTES.home)}>
    <PocketFlowHeader title={funds?'Portfolio':'Markets'} centered wideActions rightAction={!funds&&<button aria-label={'Portfolio, '+(typeof amount==='string'?amount:'loading')} className="ml-auto flex min-h-11 min-w-11 items-center justify-end gap-1.5 text-sm font-semibold tabular-nums text-emerald-600 dark:text-emerald-400" onClick={()=>open(POCKET_ROUTES.predictionFunds)}><span className="min-w-0 truncate text-emerald-700 dark:text-emerald-300">{amount}</span><PortfolioBag className="h-5 w-5 shrink-0 text-gray-600 dark:text-gray-300"/></button>} onBack={()=>funds||asset?navigate(-1):open(POCKET_ROUTES.services)}/>
    {funds?<PocketPredictionFunds onOpenPosition={marketTicker=>navigate(POCKET_BASE_PATH+POCKET_ROUTES.predictions+'?market='+encodeURIComponent(marketTicker))} onExploreMarkets={()=>open(POCKET_ROUTES.predictions)} visible={visible} toggle={toggle} value={value} getSolanaSession={value.address?solanaSessionFor(value.address):undefined}/>:asset?<PocketBitcoinPrediction key={ticker+':'+value.address} positions={value.items} hidden={!visible} read={read} address={value.address || ''} asset={asset} name={name} available={value.usdc} getAccessToken={getAccessToken} getSolanaSession={value.address?solanaSessionFor(value.address):undefined}/>:<PocketMarketCards readToken={getAccessToken} filter={filter} onFilter={n=>setParams(n?{duration:String(n)}:{},{replace:true})} onOpen={card=>{setParams({...filter?{duration:String(filter)}:{},market:card.ticker})}}/>}
    {funds&&<PocketPoweredByWorld/>}
  </PocketRouteShell>
}
