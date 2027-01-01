import {pickerAssetVisible} from '../lib/pocketPickerVisibility'
import {useContext as useEntryContext} from 'react'
import {StockCashEntry} from './PocketCashEntrySheet'
import {SwapPickerContext,type SwapSide} from './PocketSwapPicker'
import {formatPocketAssetAmount} from '../lib/pocketAmountDisplay'
import PocketBalanceRefresh from './PocketBalanceRefresh'
import PocketSelect from './PocketSelect'
import PocketExchangeLayout from './PocketExchangeLayout'
import PocketAmountShimmer from './PocketAmountShimmer'
import {pocketBaseEurcEnabled} from '../lib/pocketEurcRelease'
import {CROSS_BRIDGE_ROLLOUT_NETWORKS,crossBridgeAssets,crossBridgePair,type CrossBridgeNetwork} from '../lib/pocketCrossBridgeAssets'
import {changeCrossBridgeNetwork,changeCrossBridgeAsset,reverseCrossBridgeSelection,reverseCrossBridgeNetworks,canReverseCrossBridgeTokens,crossBridgeSelectionKey,type CrossBridgeSelection} from '../lib/pocketCrossBridgeSelection'

const labels:Record<CrossBridgeNetwork,string>={ethereum:'Ethereum',base:'Base',arbitrum:'Arbitrum',polygon:'Polygon',solana:'Solana',arc:'Arc',bsc:'BNB Chain',xlayer:'X Layer',celo:'Celo'}
/** Shared source/destination network and asset fields for cross-chain routes. */
export default function PocketCrossBridgeFields(p:{onSameNetwork?(network:CrossBridgeNetwork,asset:string,output?:string):void;availableEquivalent?:string;lockDestination?:boolean;insufficientFunds?:boolean;routeUnavailable?:boolean;displayBalance?:number|string;displayHolding?(network:CrossBridgeNetwork,asset:string):number|string|undefined;holding?(network:CrossBridgeNetwork,asset:string):number|string|undefined;holdingStatus?(network:CrossBridgeNetwork,asset:string):{loading:boolean;unavailable:boolean}|undefined;selection:CrossBridgeSelection;onSelection(s:CrossBridgeSelection):void;onArc?(side:'source'|'destination'):void;amount:string;onAmount(s:string):void;available:string|null;balanceLoading?:boolean;holdingLoading?:boolean;balanceFailed?:boolean;balanceUnavailable?:boolean;outputUnavailable?:boolean;disabled?:boolean;output?:string;inputLoading?:boolean;loading?:boolean;inputUsd?:string;outputUsd?:string}){
 const {source,destination,from,to}=p.selection,{tokenIn}=crossBridgePair(source,destination,from,to)
 const change=(selection:CrossBridgeSelection)=>{if(p.disabled||p.lockDestination&&(selection.destination!==destination||selection.to!==to)||crossBridgeSelectionKey(selection)===crossBridgeSelectionKey(p.selection))return;p.onAmount('');p.onSelection(selection)}
 const network=(side:'source'|'destination')=><div className="min-w-0 space-y-1"><p className="text-xs text-gray-500 dark:text-gray-400">{side==='source'?'Source network':'Destination network'}</p><PocketSelect assetStyle buttonClassName="gap-1 px-2 text-xs [&>img]:h-4 [&>img]:w-4 [&>svg]:h-3 [&>svg]:w-3" ariaLabel={side==='source'?'Source bridge network':'Destination bridge network'} value={p.selection[side]} disabled={p.disabled||p.lockDestination&&side==='destination'} showNetworkBalances={false} options={CROSS_BRIDGE_ROLLOUT_NETWORKS.filter(value=>!p.lockDestination||side!=='source'||value!==destination).map(value=>({value,label:labels[value],disabled:!!p.onSameNetwork&&value==='celo'&&value===p.selection[side==='source'?'destination':'source']}))} onChange={value=>{
    if(p.onSameNetwork&&value===p.selection[side==='source'?'destination':'source']){
      p.onSameNetwork(value as CrossBridgeNetwork,side==='source'?to:from)
      return
    }
    change(changeCrossBridgeNetwork(p.selection,side,value as CrossBridgeNetwork))
  }}/></div>
 const token=(side:'from'|'to')=>{
  const network=side==='from'?source:destination
  const assets=crossBridgeAssets(network).filter(t=>pickerAssetVisible(t.symbol,network)).filter(t=>network!=='base'||t.symbol!=='EURC'||pocketBaseEurcEnabled)
  const choices=assets.map(t=>{
   const current=p.holding?.(network,t.symbol),cached=p.displayHolding?.(network,t.symbol),quantity=current??cached??null
   const status=p.holdingStatus?.(network,t.symbol),fallbackLoading=(network==='celo'&&!!p.holdingLoading)||!!p.balanceLoading,loading=status?.loading??fallbackLoading
   const unavailable=status?.unavailable??!loading
   const noRoute=side==='to'&&p.routeUnavailable&&t.symbol===to
   return {value:t.symbol,label:noRoute?t.symbol+' (Unavailable right now)':t.symbol,disabled:noRoute,holding:p.holding?{network,asset:t.symbol,quantity,stale:current==null&&cached!=null,loading:quantity==null&&loading,unavailable:quantity==null&&unavailable}:undefined}
  })
  if(side==='to'&&from==='cNGN'&&!['base','celo'].includes(network))choices.push({holding:undefined,value:'cNGN',label:'cNGN (not available on '+labels[network]+')',disabled:true})
  return <PocketSelect ariaLabel={side==='from'?'Source bridge token':'Destination bridge token'} assetStyle presentation="sheet" value={p.selection[side]} disabled={p.disabled||p.lockDestination&&side==='to'} showNetworkBalances={false} options={choices} onChange={value=>change(changeCrossBridgeAsset(p.selection,side,value))}/>
 }
 const stockCash=useEntryContext(StockCashEntry)&&p.lockDestination&&destination==='xlayer'&&to==='USDC'
 const stockUsdc=stockCash&&from==='USDC'
 const balanceText=(value:string)=>stockUsdc
  ?<span className="inline-flex items-center gap-1 align-middle tabular-nums"><img src="/brand/usdc-circle-logo.png" alt="USDC" className="h-3.5 w-3.5 rounded-full grayscale contrast-200 dark:invert"/>{value}</span>
  :value+' '+from
 const picker=stockCash||p.onSameNetwork&&!p.lockDestination?{
  sourceOnly:!!stockCash,
  symbol:(side:SwapSide)=>side==='from'?from:to,
  network:(side:SwapSide)=>side==='from'?source:destination,
  choices:(side:SwapSide)=>CROSS_BRIDGE_ROLLOUT_NETWORKS.filter(chain=>!stockCash||chain!==destination).flatMap(network=>crossBridgeAssets(network)
    .filter(t=>network!=='base'||t.symbol!=='EURC'||pocketBaseEurcEnabled)
    .map(t=>({network,symbol:t.symbol,label:t.symbol,disabled:network==='celo'&&network===(side==='from'?destination:source),holding:{network,asset:t.symbol,quantity:p.displayHolding?.(network,t.symbol)??p.holding?.(network,t.symbol)??null}}))),
  change:(side:SwapSide,value:string,asset:string)=>{
    const network=value as CrossBridgeNetwork
    if(network===(side==='from'?destination:source)){p.onSameNetwork?.(network,side==='from'?asset:from,side==='to'?asset:to);return}
    change(side==='from'?{...p.selection,source:network,from:asset}:{...p.selection,destination:network,to:asset})
  }
 }:null
 return <SwapPickerContext.Provider value={picker}><div className="space-y-3">
  {!picker&&<div className="grid items-end gap-2" style={{gridTemplateColumns:'minmax(0,1fr) 44px minmax(0,1fr)'}}>{network('source')}<button type="button" aria-label="Switch bridge networks" disabled={p.disabled||p.lockDestination} onClick={()=>change(reverseCrossBridgeNetworks(p.selection))} className="flex h-11 w-11 items-center justify-center rounded-full bg-gray-100 text-gray-950 disabled:opacity-40 dark:bg-[#171717] dark:text-white"><svg aria-hidden="true" viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth="1.5"><path d="M4 8h16m-4-4 4 4-4 4M20 16H4m4-4-4 4 4 4" strokeLinecap="round" strokeLinejoin="round"/></svg></button>{network('destination')}</div>}
  <PocketExchangeLayout insufficientFunds={p.insufficientFunds} source={token('from')} destination={stockCash?<span className="inline-flex min-h-11 items-center gap-1.5 text-sm font-semibold"><img src="/brand/usdc-circle-logo.png" alt="" className="h-5 w-5 shrink-0 rounded-full grayscale contrast-200 dark:invert"/><span>Stock cash</span></span>:token('to')} amount={p.amount} amountSymbol={from} amountLabel={from+' bridge amount'} onAmount={p.onAmount} decimals={tokenIn.decimals} disabled={!!p.disabled} availableLabel={p.balanceUnavailable&&!stockUsdc?'Balance':undefined} available={p.balanceUnavailable?<PocketBalanceRefresh lastKnown={p.displayBalance!=null?balanceText(formatPocketAssetAmount(p.displayBalance,from)):undefined} loading={p.balanceLoading} failed={p.balanceFailed}/>:p.available===null?<PocketAmountShimmer label="Loading available balance"/>:balanceText(p.available)} output={p.output} outputUnavailable={p.outputUnavailable} hideOutputAsset outputAsset={to} availableEquivalent={stockUsdc?undefined:p.availableEquivalent} inputUsd={stockUsdc?undefined:p.inputUsd} outputUsd={stockCash?'':p.outputUsd} inputLoading={p.inputLoading} loading={p.loading} onReverse={stockCash?undefined:()=>change(reverseCrossBridgeSelection(p.selection))} reverseDisabled={p.lockDestination||!canReverseCrossBridgeTokens(p.selection)} reverseLabel="Switch bridge tokens"/>
 </div></SwapPickerContext.Provider>
}
