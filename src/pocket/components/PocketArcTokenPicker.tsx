import {pickerAssetVisible} from '../lib/pocketPickerVisibility'
import {useContext} from 'react'
import PocketSelect from './PocketSelect'
import {SwapPickerContext,SwapSideContext} from './PocketSwapPicker'
import PocketBalanceRefresh from './PocketBalanceRefresh'
import {usePocketSelectorValuation} from './PocketSelectorValuation'
import {formatPocketAssetAmount} from '../lib/pocketAmountDisplay'
import PocketAssetSelectTrigger from './PocketAssetSelectTrigger'
﻿import { useEffect, useRef, useState } from 'react'
import { PocketSkeletonBar } from './PocketContentSkeletons'
import PocketBottomSheet from './PocketBottomSheet'
import PocketAmountShimmer from './PocketAmountShimmer'
import { Check, ChevronDown, Search } from './PocketIcons'
import { XMarkIcon as X } from '@heroicons/react/24/outline'
import { POCKET_NATIVE_BACK_EVENT } from '../lib/pocketNativeBack'

export type ArcPickerToken = { address: string; symbol: string; name: string; decimals: number; balance: string | null; balanceStatus: string; logoURI?: string; priceLoading?: boolean; priceLabel?: string; holdingLabel?: string; holdingValueLabel?: string }
function TokenImage({ token, small = false }: { token: ArcPickerToken; small?: boolean }) {
  const [failed, setFailed] = useState(false)
  useEffect(() => setFailed(false), [token.logoURI])
  return <span className={`flex shrink-0 items-center justify-center overflow-hidden rounded-full bg-gray-100 text-xs font-bold dark:bg-white/10 ${small ? 'h-5 w-5' : 'h-10 w-10'}`}>
    {(token.logoURI?.startsWith('https://') || token.logoURI?.startsWith('/pocket-stocks/') || token.logoURI?.startsWith('/brand/')) && !failed ? <img src={token.logoURI} alt="" className={`h-full w-full object-contain ${['USDC','EURC','USDT','USDT0','USDE','USDG'].includes(token.symbol.toUpperCase())?'grayscale contrast-200 dark:invert':''}`} referrerPolicy="no-referrer" onError={() => setFailed(true)} /> : token.symbol.slice(0, 2)}
  </span>
}

type Props = { allowDiscovery?: boolean; preserveOrder?: boolean; onVisibleTokensChange?(addresses:string[]):void; resultLimit?:number; networkLabel?: string; clean?: boolean; initialLimit?: number; balancesLoading?: boolean; label: string; value: string; tokens: ArcPickerToken[]; excluded: string; disabled?: boolean; onChange(token: ArcPickerToken): void; discover(address: string): Promise<ArcPickerToken> }
export default function PocketArcTokenPicker(props:Props) {
  const picker=useContext(SwapPickerContext)
  const side=useContext(SwapSideContext)
  if (!picker||!side) return <CatalogTokenPicker {...props}/>
  const network=picker.network(side)
  const selected=props.tokens.find(t=>t.address.toLowerCase()===props.value.toLowerCase())
  return <PocketSelect ariaLabel={props.label} value={selected?.symbol??''} disabled={props.disabled||!selected} options={props.tokens.filter(t=>t.address.toLowerCase()!==props.excluded.toLowerCase()).map(t=>({
    value:t.symbol,label:t.symbol,holding:{network,asset:t.symbol,quantity:t.balance,loading:t.balance==null&&props.balancesLoading,unavailable:t.balanceStatus==='unavailable'}
  }))} onChange={symbol=>{
    const token=props.tokens.find(t=>t.symbol===symbol)
    if(token) props.onChange(token)
  }}/>
}

function CatalogTokenPicker({ label, value, tokens, excluded, disabled, onChange, discover, networkLabel = 'Arc', clean = false, initialLimit = 12, balancesLoading = false, onVisibleTokensChange, resultLimit = Infinity, allowDiscovery = true, preserveOrder = false }: Props) {
  const valuation=usePocketSelectorValuation()
  const equivalent=(token:ArcPickerToken)=>valuation?.(networkLabel==='X Layer'?'xlayer':'arc',token.symbol,token.balance)??token.holdingValueLabel
  const [open, setOpen] = useState(false)
  const [searching, setSearching] = useState(false)
  const [query, setQuery] = useState('')
  const [found, setFound] = useState<ArcPickerToken | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const root = useRef<HTMLDivElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const discovery = useRef(discover); discovery.current = discover
  const selected = tokens.find(t => t.address.toLowerCase() === value.toLowerCase())
  const normalized = query.trim().toLowerCase()
  const available = tokens.filter(t => pickerAssetVisible(t.symbol,networkLabel) && t.address.toLowerCase() !== excluded.toLowerCase())
  const filtered = available.filter(t => !normalized || [t.symbol, t.name, ...(allowDiscovery ? [t.address] : [])].some(v => v.toLowerCase().includes(normalized)))
  const listed = normalized ? filtered.slice(0,resultLimit) : (preserveOrder ? available : [...available].sort((a, b) => Number(Number(b.balance) > 0) - Number(Number(a.balance) > 0))).slice(0, initialLimit)
  const visibleKey=(open?listed.map(t=>t.address):[value]).filter(Boolean).join(',')
  const visibleCallback=useRef(onVisibleTokensChange);visibleCallback.current=onVisibleTokensChange
  useEffect(()=>{visibleCallback.current?.(visibleKey?visibleKey.split(','):[])},[visibleKey])
  useEffect(() => {
    setFound(null); setError(''); setLoading(false)
    if (!allowDiscovery || !open || !/^0x[0-9a-f]{40}$/i.test(normalized) || filtered.length || normalized === excluded.toLowerCase()) return
    let cancelled = false
    setLoading(true)
    const timer = window.setTimeout(() => { void discovery.current(normalized).then(token => { if (!cancelled && pickerAssetVisible(token.symbol,networkLabel)) setFound(token) }).catch(reason => { if (!cancelled) setError(reason instanceof Error ? reason.message : 'Token lookup is unavailable.') }).finally(() => { if (!cancelled) setLoading(false) }) }, 400)
    return () => { cancelled = true; window.clearTimeout(timer) }
  }, [open, normalized, filtered.length, excluded, allowDiscovery])
  function select(token: ArcPickerToken) { onChange(token); setOpen(false) }
  return <>
    <PocketAssetSelectTrigger ref={trigger} label={label} open={open} disabled={disabled} onClick={() => { setQuery(''); setSearching(false); setOpen(true) }} icon={selected && <TokenImage token={selected} small />}>{selected?.symbol || 'Select token'}</PocketAssetSelectTrigger>
    {open && <PocketBottomSheet layer={150} title="Select asset" onClose={()=>setOpen(false)}>
        <h2 className="mb-3 text-sm font-semibold">Select asset</h2>
        {(allowDiscovery||available.length>6) && (searching ? <label className="mb-3 flex items-center gap-2 rounded-2xl bg-gray-50 px-3 dark:bg-white/5"><Search className="h-4 w-4 shrink-0 text-gray-500 dark:text-gray-400" /><input autoFocus aria-label={`Search ${networkLabel} tokens${allowDiscovery ? " or paste contract" : ""}`} placeholder={allowDiscovery ? "Search name or paste contract" : "Search tokens"} value={query} onChange={event => setQuery(event.target.value)} className="min-w-0 flex-1 bg-transparent py-3 text-sm outline-none" /></label> : <button type="button" onClick={() => setSearching(true)} className="mb-3 flex items-center gap-2 rounded-2xl bg-gray-50 px-3 py-3 text-left text-sm text-gray-500 dark:bg-white/5 dark:text-gray-400"><Search className="h-4 w-4" />{allowDiscovery ? "Search or paste contract" : "Search tokens"}</button>)}
        {!clean && <p className="mb-2 text-xs text-gray-500 dark:text-gray-400">{normalized ? 'Search results on ' + networkLabel : 'Available on ' + networkLabel + ' · your tokens first'}</p>}
        <div role="listbox" aria-label={label} className="min-h-0 overflow-y-auto overscroll-contain">
          {[...listed, ...(found ? [found] : [])].map(token => <button type="button" role="option" aria-selected={token.address.toLowerCase()===value.toLowerCase()} key={token.address} onClick={() => select(token)} className="flex min-h-16 w-full items-center gap-3 py-3 text-left text-sm font-semibold">
            <TokenImage token={token} small />
            <span className="min-w-0 flex-1"><span className="block truncate text-sm font-bold">{token.symbol}</span>{!clean&&<span className="block truncate text-xs text-gray-500 dark:text-gray-400">{token.name}</span>}{token.priceLoading?<PocketSkeletonBar className="mt-1 h-3 w-20"/>:token.priceLabel&&<span className="block text-xs text-gray-500 dark:text-gray-400">{token.priceLabel}</span>}{normalized.startsWith('0x') && <span className="block break-all text-[10px] text-gray-500 dark:text-gray-400">{token.address}</span>}</span>
            {balancesLoading ? <PocketSkeletonBar className="h-3 w-14" /> : <span className="max-w-36 text-right text-xs tabular-nums"><span className="block">{token.holdingLabel ?? (token.balance==null?'\u2014':formatPocketAssetAmount(token.balance,token.symbol)+' '+token.symbol)}</span>{equivalent(token)&&<span className="mt-1 block text-gray-500 dark:text-gray-400">{equivalent(token)}</span>}</span>}<span aria-hidden="true" className={'h-4 w-4 shrink-0 rounded-full border '+(token.address.toLowerCase()===value.toLowerCase()?'border-4 border-gray-950 dark:border-white':'border-gray-300 dark:border-gray-600')}/>
          </button>)}
          {normalized&&filtered.length>resultLimit&&<p className="py-3 text-xs text-gray-500">Refine your search to see more stocks.</p>}
          {loading && <div role="status" aria-label="Looking up asset" aria-busy="true" className="flex items-center gap-3 py-6"><PocketSkeletonBar className="h-10 w-10 rounded-full" /><div className="space-y-2"><PocketSkeletonBar className="h-3 w-24" /><PocketSkeletonBar className="h-3 w-36" /></div></div>}
          {error && <p role="alert" className="py-4 text-xs text-red-600">{error}</p>}
          {!listed.length && !found && !loading && !error && <p className="py-6 text-center text-xs text-gray-500 dark:text-gray-400">{allowDiscovery ? "No matching token. Search by name or contract." : "No matching token."}</p>}
        </div>
        {listed.some(t=>t.balance==null)&&<div className="mt-3 text-right"><PocketBalanceRefresh loading={balancesLoading} failed={listed.some(t=>['error','unavailable'].includes(t.balanceStatus))}/></div>}
    </PocketBottomSheet>}
  </>
}
