import {useState} from 'react'
import type {PredictionValue} from '../hooks/usePocketPredictionValue'
import {formatPocketAssetAmount} from '../lib/pocketAmountDisplay'
import PocketBottomSheet from './PocketBottomSheet'
import PocketAmountShimmer from './PocketAmountShimmer'
import {ChevronRight} from './PocketIcons'

export default function PocketPredictionFunds({onSend,value}:{onSend:()=>void;value:PredictionValue}){
  const {address,usdc,cash,positions,resolved}=value
  const [receive,setReceive]=useState(false)
  const [copyState,setCopyState]=useState('')
  async function copy(){if(address)try{await navigator.clipboard.writeText(address);setCopyState('Address copied')}catch{setCopyState('Select the address to copy it')}}
  return <section className="flex flex-col">
    {receive&&<PocketBottomSheet title="Receive USDC" onClose={()=>{setReceive(false);setCopyState('')}}>
      <h2 className="mb-5 text-center text-base font-semibold tracking-[-0.025em]">Receive USDC</h2>
      <div className="space-y-4"><p className="text-sm">Send USDC on Solana to your Pocket wallet.</p><p className="select-all break-all rounded-2xl bg-gray-50 p-4 text-sm dark:bg-neutral-900">{address}</p>
      {copyState&&<p role="status" className="text-sm">{copyState}</p>}<button className="pocket-cta-primary w-full" onClick={()=>void copy()}>Copy address</button></div></PocketBottomSheet>}
      <p className="text-sm text-gray-600 dark:text-gray-400">Available to predict</p>
      <p className="mb-5 text-3xl font-semibold tracking-tight tabular-nums">{usdc!==undefined?formatPocketAssetAmount(usdc,'USDC')+' USDC':resolved?'Balance unavailable':<PocketAmountShimmer/>}</p>
      <div className="mb-4 flex items-center justify-between gap-2 text-sm"><span>Settled payouts</span><strong className="font-semibold">{typeof cash==='number'?formatPocketAssetAmount(cash,'CASH')+' CASH':cash===null||(!address&&resolved)?'Balance unavailable':<PocketAmountShimmer/>}</strong></div>
      <div className="mb-4 flex justify-between text-sm"><span>Open predictions value</span><strong className="font-semibold">{typeof positions==='number'?positions.toLocaleString('en-US',{style:'currency',currency:'USD'}):positions===null||(!address&&resolved)?'Value unavailable':<PocketAmountShimmer/>}</strong></div>
      <p className="mb-3 text-sm text-gray-600 dark:text-gray-400">World uses your Pocket Solana wallet. Winning payouts arrive in CASH.</p>
      {[{label:'Receive USDC',action:()=>setReceive(true)},{label:'Send USDC',action:onSend}].map(item=><button key={item.label} disabled={!address} onClick={item.action} className="flex min-h-12 w-full items-center justify-between text-sm font-semibold disabled:opacity-40">{item.label}<ChevronRight className="h-4 w-4"/></button>)}
  </section>
}
