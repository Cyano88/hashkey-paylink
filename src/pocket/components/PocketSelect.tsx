import {pickerAssetVisible} from '../lib/pocketPickerVisibility'
import { networkEnabled } from '../../lib/networkAvailability'
import PocketSelectorBalance,{type PocketSelectorHolding} from './PocketSelectorBalance'
import {pocketAssetIcon} from './pocketAssetIcon'
import PocketCashIcon from './PocketCashIcon'
import PocketProviderMark from './PocketProviderMark'
import {sortPocketNetworks} from '../lib/pocketNetworkOrder'
import {pocketNativeAsset} from '../lib/pocketNativeAssets'
import PocketAssetSelectTrigger from './PocketAssetSelectTrigger'
import PocketUpcomingXLayer from './PocketUpcomingXLayer'
import PocketNetworkBalance from './PocketNetworkBalance'
import { POCKET_NATIVE_BACK_EVENT } from '../lib/pocketNativeBack'
import PocketBottomSheet from './PocketBottomSheet'
import PocketNetworkMark from './PocketNetworkMark'
import PocketSwapPicker,{SwapSideContext,SwapPickerContext} from './PocketSwapPicker'
import { useContext,useEffect, useRef, useState } from 'react'
import { Check, ChevronDown, Search } from './PocketIcons'
import { cn } from '../../lib/utils'

export type PocketSelectOption = {
  value: string
  label: string
  holding?: PocketSelectorHolding
  imageUrl?: string
  disabled?: boolean
}

export default function PocketSelect({
  value,
  options: suppliedOptions,
  onChange,
  disabled = false,
  placeholder = 'Select an option',
  ariaLabel,
  selectionTitle,
  className,
  buttonClassName,
  searchable = false,
  presentation = 'dropdown',
  searchPlaceholder = 'Search',
  showNetworkBalances = true,
  networkBalanceAsset = 'USDC',
  showUpcomingXLayer = false,
  initialOpen=false,layer=85,onDismiss,
  assetStyle=false,
}: {
  initialOpen?:boolean;layer?:number;onDismiss?:()=>void
  assetStyle?:boolean
  value: string
  options: PocketSelectOption[]
  onChange: (value: string) => void
  disabled?: boolean
  placeholder?: string
  ariaLabel: string
  selectionTitle?: string
  className?: string
  buttonClassName?: string
  presentation?: 'dropdown' | 'sheet'
  searchable?: boolean
  searchPlaceholder?: string
  showUpcomingXLayer?: boolean
  networkBalanceAsset?: 'USDC' | 'USDT'
  showNetworkBalances?: boolean
}) {
  const [open, setOpen] = useState(initialOpen)
  const [query, setQuery] = useState('')
  const rootRef = useRef<HTMLDivElement>(null)
  const options = (/network|chain/i.test(ariaLabel) ? suppliedOptions.filter(option => networkEnabled(option.value))
    : /asset|token/i.test(ariaLabel) ? suppliedOptions.filter(option => option.value === 'POL' ? networkEnabled('polygon') : !['CELO','cNGN'].includes(option.value) || networkEnabled('celo'))
    : suppliedOptions).filter(option=>!(/asset|token|currency|coin/i.test(ariaLabel)||option.holding)||pickerAssetVisible(option.value,option.holding?.network))
  const selected = options.find(option => option.value === value)
  const unavailable = disabled || options.length === 0
  const pickerTitle = selectionTitle || 'Select asset'
  const normalizedQuery = query.trim().toLocaleLowerCase()
  const filteredOptions = searchable && normalizedQuery
    ? options.filter(option => option.label.toLocaleLowerCase().includes(normalizedQuery))
    : options

  useEffect(() => {
    if (!open || presentation === 'sheet') return
    const close = (event: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) setOpen(false)
    }
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false)
    }
    const nativeBack = (event: Event) => {
      if (!rootRef.current || event.defaultPrevented) return // Network sheets handle their own Back.
      const dialogs = document.querySelectorAll('[role="dialog"], [aria-modal="true"]')
      if (dialogs.length && !dialogs[dialogs.length - 1].contains(rootRef.current)) return
      event.preventDefault(); event.stopImmediatePropagation(); setOpen(false)
    }
    window.addEventListener(POCKET_NATIVE_BACK_EVENT, nativeBack, true)
    document.addEventListener('mousedown', close)
    document.addEventListener('keydown', closeOnEscape)
    return () => {
      window.removeEventListener(POCKET_NATIVE_BACK_EVENT, nativeBack, true)
      document.removeEventListener('mousedown', close)
      document.removeEventListener('keydown', closeOnEscape)
    }
  }, [open, presentation])

  useEffect(() => {
    if (unavailable) setOpen(false)
  }, [unavailable])

  useEffect(() => {
    if (!open) setQuery('')
  }, [open])

  const assetOptions = options.length > 0 && options.every(option => ['USDC','USDT','USDe','USDG','EURC','BNB','CELO','cNGN'].includes(option.value) || !!pocketNativeAsset(option.value))
  const assetIcon = pocketAssetIcon
  const swapPicker=useContext(SwapPickerContext),side=useContext(SwapSideContext)
  useEffect(()=>{if(side)swapPicker?.observe?.(side,value)},[swapPicker,side,value])
  if(swapPicker?.sourceOnly&&side==='to')return <span className="inline-flex min-h-11 items-center gap-2 text-sm font-semibold">{assetIcon('USDC')}Cash balance</span>
  if(swapPicker&&side)return <PocketSwapPicker side={side} network={swapPicker.network(side)} value={value} options={options} choices={swapPicker.choices(side)} icon={assetIcon} disabled={unavailable} select={(network,symbol)=>network===swapPicker.network(side)?onChange(symbol):swapPicker.change(side,network,symbol)}/>
  const networkOptions = /network/i.test(ariaLabel) && options.length > 0 && options.every(option => ['base','arbitrum','arc','solana','ethereum','polygon','xlayer','bsc','celo'].includes(option.value))
  const networkIcon=(option:PocketSelectOption)=>option.label==='Cash balance'?<PocketCashIcon className="h-5 w-5 shrink-0"/>:<PocketNetworkMark network={option.value}/>
  const networkLabel=(option:PocketSelectOption)=>option.value==='celo'
    ? <span className="inline-flex items-center gap-1.5">{option.label}<span className="rounded-md bg-gray-100 px-1.5 py-0.5 text-[10px] font-medium leading-none text-gray-600 dark:bg-white/10 dark:text-gray-300">Beta</span></span>
    : option.label
  const networkChoices: (PocketSelectOption & {upcoming?:boolean})[] = [...options,...(showUpcomingXLayer&&!options.some(option=>option.value==='xlayer')?[{value:'xlayer',label:'X Layer',upcoming:true}]:[])]
  if (networkOptions) return <div className={className}>
    {assetStyle?<PocketAssetSelectTrigger label={ariaLabel} open={open} disabled={unavailable} onClick={()=>setOpen(true)} className={buttonClassName} icon={selected&&networkIcon(selected)}>{selected?networkLabel(selected):placeholder}</PocketAssetSelectTrigger>:<button type="button" aria-label={ariaLabel} aria-haspopup="dialog" aria-expanded={open} disabled={unavailable} onClick={()=>setOpen(true)} className={cn('flex min-h-11 w-full items-center gap-2 rounded-xl border border-gray-200 px-3 text-sm font-semibold disabled:opacity-60 dark:border-[#262626]',buttonClassName)}>
      {selected && networkIcon(selected)}<span className="flex-1 text-left">{selected?networkLabel(selected):placeholder}</span><ChevronDown className="h-4 w-4"/>
    </button>}
    {open && <PocketBottomSheet layer={layer} title="Select network" onClose={()=>{setOpen(false);onDismiss?.()}}><h2 className="mb-3 text-sm font-bold">Select network</h2><div role="listbox" aria-label={ariaLabel}>{sortPocketNetworks(networkChoices,option=>option.value).map(option=>option.upcoming?<PocketUpcomingXLayer key={option.value}/>:<button key={option.value} type="button" role="option" aria-selected={option.value===value} disabled={option.disabled} onClick={()=>{if(option.value!==value)onChange(option.value);setOpen(false)}} className="flex min-h-14 w-full items-center gap-3 text-left text-sm font-semibold disabled:opacity-50">{networkIcon(option)}<span className="flex-1">{networkLabel(option)}</span>{option.holding?<PocketSelectorBalance {...option.holding}/>:showNetworkBalances && <PocketNetworkBalance network={option.value} asset={networkBalanceAsset}/>}<span aria-hidden="true" className={cn('h-4 w-4 rounded-full border',option.value===value?'border-4 border-gray-950 dark:border-white':'border-gray-300 dark:border-gray-600')}/></button>)}</div></PocketBottomSheet>}
  </div>

  if(assetOptions)return <div className={className}>
    <PocketAssetSelectTrigger label={ariaLabel} open={open} disabled={unavailable} onClick={()=>setOpen(true)} className={buttonClassName} icon={selected&&assetIcon(selected.value)}>{selected?.label||placeholder}</PocketAssetSelectTrigger>
    {open&&<PocketBottomSheet layer={layer} title={pickerTitle} onClose={()=>{setOpen(false);onDismiss?.()}}><h2 className="mb-3 text-sm font-semibold">{pickerTitle}</h2><div role="listbox" aria-label={ariaLabel}>{options.map(option=><button key={option.value} type="button" role="option" aria-selected={option.value===value} disabled={option.disabled} onClick={()=>{if(option.value!==value)onChange(option.value);setOpen(false)}} className="flex min-h-16 w-full items-center gap-3 text-left text-sm font-semibold disabled:opacity-40">{assetIcon(option.value)}<span className="flex-1">{option.label}</span>{option.holding&&<PocketSelectorBalance {...option.holding} showAsset={false}/>}<span aria-hidden="true" className={cn('h-4 w-4 rounded-full border',option.value===value?'border-4 border-gray-950 dark:border-white':'border-gray-300 dark:border-gray-600')}/></button>)}</div></PocketBottomSheet>}
  </div>

  if (presentation === 'sheet') return <div className={className}>
    <button type="button" aria-label={ariaLabel} aria-haspopup="dialog" aria-expanded={open} disabled={unavailable} onClick={()=>setOpen(true)} className={cn('flex min-h-12 w-full items-center justify-between gap-3 rounded-xl border border-gray-200 bg-white px-3 py-2 text-left text-sm font-semibold text-gray-950 outline-none   disabled:opacity-50 dark:border-[#262626] dark:bg-[#121212] dark:text-white',buttonClassName)}>
      {selected?.imageUrl&&<PocketProviderMark src={selected.imageUrl} size="selector"/>}<span className={cn('min-w-0 flex-1 truncate',!selected&&'text-gray-400')}>{selected?.label??placeholder}</span><ChevronDown className="h-4 w-4 shrink-0 text-gray-500 dark:text-gray-400"/>
    </button>
    {open&&<PocketBottomSheet layer={layer} title={ariaLabel} maxHeight="calc(414px + var(--pocket-bottom-clearance, 0px))" onClose={()=>{setOpen(false);onDismiss?.()}}>
      <h2 className="mb-3 shrink-0 pr-10 text-sm font-bold">{ariaLabel}</h2>
      {searchable&&<label className="mb-3 flex min-h-12 shrink-0 items-center gap-3 rounded-xl border border-gray-200 px-3 dark:border-[#262626]"><Search className="h-4 w-4 shrink-0 text-gray-500"/><input value={query} onChange={event=>setQuery(event.target.value)} placeholder={searchPlaceholder} aria-label={searchPlaceholder} className="min-w-0 flex-1 bg-transparent py-3 text-sm outline-none"/></label>}
      <div role="listbox" aria-label={ariaLabel} className="min-h-0 overflow-y-auto overscroll-y-contain">{filteredOptions.map(option=><button key={option.value} type="button" role="option" aria-selected={option.value===value} disabled={option.disabled} onClick={()=>{if(option.disabled)return;if(option.value!==value)onChange(option.value);setOpen(false)}} className="flex min-h-14 w-full items-center gap-3 py-3 text-left text-sm font-semibold disabled:opacity-50">
        <>{option.imageUrl&&<PocketProviderMark src={option.imageUrl} size="list"/>}</><span className="min-w-0 flex-1 break-words">{option.label}</span><span aria-hidden="true" className={cn('h-4 w-4 shrink-0 rounded-full border',option.value===value?'border-4 border-gray-950 dark:border-white':'border-gray-300 dark:border-gray-600')}/>
      </button>)}</div>
      {!filteredOptions.length&&<p className="py-6 text-center text-xs text-gray-500 dark:text-gray-400">No matching options</p>}
    </PocketBottomSheet>}
  </div>

  return (
    <div ref={rootRef} className={cn('relative', className)}>
      <button
        type="button"
        aria-label={ariaLabel}
        aria-haspopup="listbox"
        aria-expanded={open}
        disabled={unavailable}
        onClick={() => {
          if (!options.length) return
          setOpen(current => !current)
        }}
        className={cn(
          'flex min-h-10 w-full items-center justify-between gap-3 rounded-xl border border-gray-200 bg-white px-3 py-2 text-left text-sm font-semibold text-gray-900 shadow-sm outline-none transition-all hover:border-blue-300 hover:bg-blue-50/70    disabled:cursor-not-allowed disabled:opacity-60 dark:border-[#262626] dark:bg-[#121212] dark:text-white dark:hover:border-blue-400/40 dark:hover:bg-blue-400/10 ',
          buttonClassName,
        )}
      >
        {assetOptions && selected && assetIcon(selected.value)}
        <span className={cn('min-w-0 flex-1 truncate', !selected && 'text-gray-400')}>{selected?.label ?? placeholder}</span>
        <ChevronDown className={cn('h-4 w-4 shrink-0 text-gray-500 dark:text-gray-400 transition-transform', open && 'rotate-180 text-blue-500')} />
      </button>

      {open && options.length > 0 && (
        <div role="listbox" aria-label={ariaLabel} className="absolute left-0 right-0 top-full z-[80] mt-1.5 max-h-64 overflow-y-auto rounded-2xl border border-gray-200 bg-white p-1.5 shadow-[0_18px_50px_rgba(15,23,42,0.18)] dark:border-[#262626] dark:bg-[#121212] dark:shadow-[0_22px_60px_rgba(0,0,0,0.5)]">
          {searchable && (
            <label className="sticky top-0 z-10 mb-1.5 flex min-h-11 items-center gap-2 rounded-xl border border-gray-200 bg-white px-3 shadow-sm    dark:border-[#262626] dark:bg-[#121212]">
              <Search className="h-4 w-4 shrink-0 text-gray-500 dark:text-gray-400" />
              <input autoFocus value={query} onChange={event => setQuery(event.target.value)} onKeyDown={event => event.stopPropagation()} placeholder={searchPlaceholder} aria-label={searchPlaceholder} className="min-w-0 flex-1 bg-transparent py-2 text-sm font-semibold text-gray-900 outline-none placeholder:text-gray-400 dark:text-white" />
            </label>
          )}
          {filteredOptions.map(option => {
            const active = option.value === value
            return (
              <button
                key={option.value}
                type="button"
                role="option"
                aria-selected={active}
                disabled={option.disabled}
                onClick={() => {
                  if (option.disabled) return
                  if(option.value!==value)onChange(option.value)
                  setOpen(false)
                }}
                className={cn(
                  'flex min-h-10 w-full items-center justify-between gap-3 rounded-xl px-3 py-2 text-left text-sm font-semibold transition-colors',
                  active
                    ? 'bg-blue-50 text-blue-700 dark:bg-blue-400/15 dark:text-blue-200'
                    : 'text-gray-700 hover:bg-blue-50 hover:text-blue-700 dark:text-gray-200 dark:hover:bg-blue-400/10 dark:hover:text-blue-200',
                  option.disabled && 'cursor-not-allowed text-gray-300 hover:bg-transparent hover:text-gray-300 dark:text-gray-600 dark:hover:bg-transparent dark:hover:text-gray-600',
                )}
              >
                {assetOptions && assetIcon(option.value)}<span className="flex-1">{option.label}</span>
                {active && <Check className="h-4 w-4 shrink-0 stroke-[2.5]" />}
              </button>
            )
          })}
          {filteredOptions.length === 0 && <p className="px-3 py-6 text-center text-xs font-medium text-gray-500 dark:text-gray-400">No matching options</p>}
        </div>
      )}
    </div>
  )
}
