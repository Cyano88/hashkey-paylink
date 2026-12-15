import {useState} from 'react'
import PocketWorldCashIcon from './PocketWorldCashIcon'

function grouped(amount:string) {
  if (!/^\d+(?:\.\d+)?$/.test(amount)) return amount
  const [integer, decimals] = amount.split('.')
  return integer.replace(/\B(?=(\d{3})+(?!\d))/g, ',') + (decimals ? '.' + decimals : '')
}

export function cashSummary(value:number) {
  if (value > 0 && value < 0.01) return '<0.01'
  return value.toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:2})
}

export function WorldReceiptUnits({amount, symbol, fee=false,equivalent}: {amount:string; symbol:string; fee?:boolean;equivalent?:string|null}) {
  const [failed,setFailed] = useState(false)
  const asset = symbol.toUpperCase()
  const hasMark = !fee && (asset === 'CASH' || (asset === 'USDC' && !failed))
  const units=<span data-market-units className="inline-flex max-w-full items-center justify-end gap-1.5 align-middle tabular-nums">
    {hasMark && (asset === 'CASH' ? <PocketWorldCashIcon className="h-4 w-4 shrink-0"/> :
      <img src="/brand/usdc-circle-logo.png" alt="" onError={()=>setFailed(true)} className="h-4 w-4 shrink-0 rounded-full object-contain grayscale contrast-200 dark:invert"/>)}
    <span className="min-w-0 [overflow-wrap:anywhere]">{grouped(amount)}<span className={hasMark?'sr-only':undefined}> {asset}</span></span>
  </span>
  return equivalent?<span className="inline-flex max-w-full flex-col items-end gap-0.5">{units}<span className="text-xs font-medium tabular-nums text-gray-500 dark:text-gray-400">{equivalent}</span></span>:units
}

export function worldReceiptDate(time:number) {
  return new Intl.DateTimeFormat('en-GB',{day:'numeric',month:'short',year:'numeric',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).format(time)
}
