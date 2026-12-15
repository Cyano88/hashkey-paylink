import {useContext as useEntryContext} from 'react'
import {StockCashEntry} from './PocketCashEntrySheet'
import {usePocketSelectorValuation} from './PocketSelectorValuation'
import {useContext} from 'react'
import PocketBridgeForm,{type PocketBridgeFormProps} from './PocketBridgeForm'
import PocketCrossBridgeFields from './PocketCrossBridgeFields'
import {PocketBridgeTrackingContext} from './PocketBridgeTrackingContext'
import {CROSS_BRIDGE_ROLLOUT_NETWORKS,crossBridgePair} from '../lib/pocketCrossBridgeAssets'
import {crossBridgeSelectionKey,type CrossBridgeSelection} from '../lib/pocketCrossBridgeSelection'
import {formatPocketAssetAmount} from '../lib/pocketAmountDisplay'

const labels={ethereum:'Ethereum',base:'Base',arbitrum:'Arbitrum',polygon:'Polygon',solana:'Solana',arc:'Arc',bsc:'BNB Chain',xlayer:'X Layer',celo:'Celo'}
type Review=NonNullable<PocketBridgeFormProps['quote']>&{selectionKey:string;amount:string}
type Props=Omit<PocketBridgeFormProps,'asset'|'destinationAsset'|'source'|'destination'|'sources'|'destinations'|'onSource'|'onDestination'|'onReverse'|'renderFields'|'decimals'|'quote'|'reviewSheet'>&{
 insufficientFunds?:boolean
 lockDestination?:boolean
 onSameNetwork?(network:CrossBridgeSelection["source"],asset:string,output?:string):void
 holdingLoading?:boolean
 displayHolding?(network:CrossBridgeSelection['source'],asset:string):number|string|undefined
 holding?(network:CrossBridgeSelection['source'],asset:string):number|string|undefined
 holdingStatus?(network:CrossBridgeSelection['source'],asset:string):{loading:boolean;unavailable:boolean}|undefined
 selection:CrossBridgeSelection
 onSelection(selection:CrossBridgeSelection):void
 onArc?(side:'source'|'destination'):void
 previewPending?:boolean
 previewUsdValue?:number
 pricePreview?:string
 quote?:Review|null
 routeUnavailable?:boolean
}
/** Uses the existing confirmation/CTA lifecycle; execution must bind this exact route. */
export default function PocketCrossBridgeForm(p:Props){
 const valuation=usePocketSelectorValuation()
 const {selection}=p,{tokenIn}=crossBridgePair(selection.source,selection.destination,selection.from,selection.to)
 const key=crossBridgeSelectionKey(selection),tracking=useContext(PocketBridgeTrackingContext)
 // Legacy tracking carries a single stablecoin and cannot represent a cross-asset transfer.
 // Fail closed until a matching, token-bound tracking record is supplied by execution.
 if(tracking&&(tracking.selectionKey!==key||tracking.source!==selection.source||tracking.destination!==selection.destination||tracking.asset!==selection.from||tracking.destinationAsset!==selection.to))throw Error('Bridge tracking route does not match the selected assets.')
 const quote=p.quote?.selectionKey===key&&p.quote.amount===p.amount?p.quote:null
 const stockCash=useEntryContext(StockCashEntry)
 return <PocketBridgeForm {...p} compact={stockCash||p.compact} fixedLayout reviewSheet asset={selection.from} destinationAsset={selection.to} source={selection.source} destination={selection.destination} decimals={tokenIn.decimals} quote={quote}
  sources={CROSS_BRIDGE_ROLLOUT_NETWORKS.map(value=>({value,label:labels[value]}))} destinations={CROSS_BRIDGE_ROLLOUT_NETWORKS.map(value=>({value,label:labels[value]}))} onSource={()=>{}} onDestination={()=>{}}
  renderFields={state=><PocketCrossBridgeFields insufficientFunds={p.insufficientFunds} onSameNetwork={p.onSameNetwork} lockDestination={p.lockDestination} routeUnavailable={p.routeUnavailable} holdingLoading={p.holdingLoading} holding={p.holding} holdingStatus={p.holdingStatus} displayHolding={p.displayHolding} displayBalance={p.displayBalance} selection={selection} onSelection={p.onSelection} onArc={p.onArc} amount={state.amount} onAmount={p.onAmount} available={p.balance==null?null:formatPocketAssetAmount(p.balance,selection.from)} balanceUnavailable={p.balanceUnavailable} balanceLoading={p.balanceLoading} balanceFailed={p.balanceFailed} disabled={state.disabled} availableEquivalent={state.availableEquivalent} inputUsd={state.inputUsd} outputUsd={p.pricePreview&&p.previewUsdValue?valuation?.(selection.destination,selection.to,p.pricePreview,p.previewUsdValue,true):state.outputUsd} output={p.pricePreview ? formatPocketAssetAmount(p.pricePreview,selection.to) : state.output} inputLoading={state.inputLoading} loading={!p.pricePreview&&(state.loading||p.previewPending)} outputUnavailable={!p.pricePreview && state.outputUnavailable}/>}
 />
}
