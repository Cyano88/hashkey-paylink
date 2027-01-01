import {pickerAssetVisible} from '../lib/pocketPickerVisibility'
﻿import {useState} from 'react'
import {useNavigate} from 'react-router-dom'
import {networkEnabled} from '../../lib/networkAvailability'
import {pocketNativeAsset,pocketNativeAssetsEnabled} from '../lib/pocketNativeAssets'
import {pocketSendAssetOptions} from '../lib/pocketSendAssets'
import {pocketUsdtEnabled} from '../lib/pocketBaseUsdt'
import {supportsPocketUsdt} from '../lib/pocketUsdtAssets'
import {POCKET_BASE_PATH,POCKET_ROUTES} from '../lib/pocketRoutes'
import usePocketIdentity from '../hooks/usePocketIdentity'
import usePocketWallets from '../hooks/usePocketWallets'
import usePocketPortfolio from '../hooks/usePocketPortfolio'
import usePocketNativeBalances from '../hooks/usePocketNativeBalances'
import usePocketEurcBalances from '../hooks/usePocketEurcBalances'
import usePocketBscBalances from '../hooks/usePocketBscBalances'
import usePocketCashReviewFiat from '../hooks/usePocketCashReviewFiat'
import PocketBottomSheet from './PocketBottomSheet'
import PocketSelectorBalance from './PocketSelectorBalance'
import {PocketSelectorValuationContext} from './PocketSelectorValuation'
import {pocketAssetIcon} from './pocketAssetIcon'
import PocketNetworkMark from './PocketNetworkMark'
import {ChevronDown} from './PocketIcons'

const labels:Record<string,string>={base:'Base',arc:'Arc',solana:'Solana',xlayer:'X Layer',bsc:'BNB Chain',ethereum:'Ethereum',arbitrum:'Arbitrum',polygon:'Polygon'}
const pairs=pocketSendAssetOptions(pocketUsdtEnabled,pocketNativeAssetsEnabled).flatMap(({value:asset})=>{
 const networks:readonly string[]=pocketNativeAsset(asset)?.networks??(asset==='EURC'?['base']:['USDG','USDe'].includes(asset)?['xlayer']:Object.keys(labels).filter(n=>asset==='USDC'||supportsPocketUsdt(n)||['bsc','xlayer'].includes(n)))
 return networks.filter(networkEnabled).filter(n=>pickerAssetVisible(asset,n)).map(network=>({asset,network}))
})
type Pair={asset:string;network:string}
function Mark({asset,network}:Pair){
 return <span aria-hidden="true" className="relative inline-flex shrink-0 [&>:first-child]:h-9 [&>:first-child]:w-9">{pocketAssetIcon(asset)}<span className="absolute -bottom-1 -right-1 rounded-full bg-white text-[11px] ring-1 ring-white dark:bg-gray-950 dark:ring-gray-950"><PocketNetworkMark network={network} inline/></span></span>
}

function Choices({current,choose}:{current:Pair;choose:(p:Pair)=>void}){
 const identity=usePocketIdentity(),wallets=usePocketWallets(identity)
 const input={owner:identity.authenticated?identity.email:'',getAccessToken:identity.getAccessToken,wallets:wallets.wallets}
 const native=usePocketNativeBalances(input),eurc=usePocketEurcBalances({...input,enabled:pairs.some(p=>p.asset==='EURC')})
 const bsc=usePocketBscBalances(),xlayer=usePocketPortfolio(),fiat=usePocketCashReviewFiat(true)
 function holding({network,asset}:Pair){
  if(network==='xlayer'||network==='bsc'){
   const portfolio=network==='bsc'?bsc:xlayer
   const row=portfolio.holdings.find(r=>r.symbol===asset)
   return {quantity:row?.known?row.quantity:null,valueUsd:row?.known?row.valueUsd:null,loading:!row?.known&&!portfolio.unavailable&&!portfolio.complete}
  }
  if(asset==='EURC'||pocketNativeAsset(asset)){
   const source=asset==='EURC'?eurc:native
   const row=source.rows.find(r=>r.network===network)
   return {quantity:row?.quantity??null,valueUsd:row?.valueUsd,loading:source.busy&&row?.quantity==null}
  }
  const row=wallets.displayRows.find(r=>r.key===network)
  const quantity=asset==='USDT'?row?.usdt:row?.known?row.balance:null
  return {quantity:quantity??null,valueUsd:quantity??null,loading:quantity==null&&!wallets.resolved}
 }
 return <PocketSelectorValuationContext.Provider value={(_,asset,qty,usd)=>qty==null?undefined:usd!=null?fiat.equivalent(String(usd),'USDC'):fiat.equivalent(String(qty),asset)}>
  <div data-send-choices data-sheet-scroll className="min-h-0 overflow-y-auto overscroll-contain" role="listbox" aria-label="Send asset">
   {pairs.map(pair=>{
    const {asset,network}=pair,selected=current.asset===asset&&current.network===network
    return <button type="button" role="option" aria-label={asset+' on '+labels[network]} aria-selected={selected} key={network+asset} onClick={()=>choose(pair)} className="flex min-h-16 w-full items-center gap-3 text-left text-sm font-medium">
     <Mark {...pair}/><PocketSelectorBalance {...pair} {...holding(pair)} pickerLabel={asset}/>
    </button>
   })}
  </div>
 </PocketSelectorValuationContext.Provider>
}
export default function PocketSendPicker({asset,network,disabled}:Pair&{disabled?:boolean}){
 const [open,setOpen]=useState(false),navigate=useNavigate()
 const close=()=>setOpen(false)
 function choose(next:Pair){
  close()
  if(disabled||next.asset===asset&&next.network===network)return
  navigate(POCKET_BASE_PATH+POCKET_ROUTES.send+'?'+new URLSearchParams({mode:'address',...next}),{replace:true})
 }
 return <>
  <button type="button" aria-label={'Send asset, '+asset+' on '+labels[network]} aria-haspopup="dialog" aria-expanded={open} disabled={disabled} onClick={()=>setOpen(true)} className="flex min-h-14 w-full items-center gap-3 rounded-full border border-gray-200 bg-white px-4 dark:border-[#262626] dark:bg-[#0D0D0D]">
   <Mark asset={asset} network={network}/><span className="flex-1 text-left">{asset}</span>{!disabled&&<ChevronDown className="h-4 w-4"/>}
  </button>
  {open&&<PocketBottomSheet title="Select asset" swipeToClose showCloseButton={false} maxHeight="90dvh" onClose={close}>
   <button type="button" className="sr-only focus:not-sr-only" onClick={close}>Close asset selector</button>
   <h2 className="mb-3 shrink-0 text-center text-sm font-semibold">Select asset</h2>
   <Choices current={{asset,network}} choose={choose}/>
  </PocketBottomSheet>}
 </>
}
