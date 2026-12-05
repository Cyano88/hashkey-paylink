import {useEffect,useState} from 'react'
import usePocketIdentity from '../hooks/usePocketIdentity'
import usePocketWallets from '../hooks/usePocketWallets'
import {pocketApiUrl} from '../lib/pocketRoutes'
import {formatPocketAssetAmount} from '../lib/pocketAmountDisplay'
import PocketBottomSheet from './PocketBottomSheet'
import PocketAmountShimmer from './PocketAmountShimmer'
import {ChevronRight} from './PocketIcons'

export default function PocketPredictionFunds({onClose,onSend}:{onClose:()=>void;onSend:()=>void}){
  const identity=usePocketIdentity()
  const wallets=usePocketWallets(identity)
  const address=wallets.wallets.solana?.address
  const row=wallets.displayRows.find(item=>item.key==='solana')
  const [settled,setSettled]=useState<{address:string;amount:string|null}|null>(null)
  const [receive,setReceive]=useState(false)
  const [copyState,setCopyState]=useState('')
  useEffect(()=>{
    if(!address)return
    const request=new AbortController()
    async function load(){
      try{
        const r=await fetch(pocketApiUrl('/api/solana-balance'),{method:'POST',signal:request.signal,headers:{'Content-Type':'application/json'},body:JSON.stringify({asset:'CASH',accountAddress:address})})
        if(!r.ok)throw Error()
        const data=await r.json()
        if(!data.ok||!/^\d+$/.test(data.balance))throw Error()
        const units=BigInt(data.balance)
        const value=(units/1000000n).toString()+'.'+(units%1000000n).toString().padStart(6,'0')
        if(!request.signal.aborted)setSettled({address:address!,amount:value})
      }catch{if(!request.signal.aborted)setSettled({address:address!,amount:null})}
    }
    void load()
    return ()=>request.abort()
  },[address])
  async function copy(){if(address)try{await navigator.clipboard.writeText(address);setCopyState('Address copied')}catch{setCopyState('Select the address to copy it')}}
  return <PocketBottomSheet title={receive?'Receive USDC':'Prediction funds'} onClose={onClose} onBack={receive?()=>setReceive(false):undefined}>
    <h2 className="mb-5 text-center text-base font-semibold tracking-[-0.025em]">{receive?'Receive USDC':'Prediction funds'}</h2>
    {receive?<div className="space-y-4"><p className="text-sm">Send USDC on Solana to your Pocket wallet.</p><p className="select-all break-all rounded-2xl bg-gray-50 p-4 text-sm dark:bg-neutral-900">{address}</p>
      {copyState&&<p role="status" className="text-sm">{copyState}</p>}<button className="pocket-cta-primary w-full" onClick={()=>void copy()}>Copy address</button></div>:<>
      <p className="text-sm text-gray-600 dark:text-gray-400">Available to predict</p>
      <p className="mb-5 text-3xl font-semibold tracking-tight tabular-nums">{row?.known?formatPocketAssetAmount(row.balance,'USDC')+' USDC':wallets.resolved?'Balance unavailable':<PocketAmountShimmer/>}</p>
      <div className="mb-4 flex items-center justify-between gap-2 text-sm"><span>Settled payouts</span><strong className="font-semibold">{address&&settled?.address===address?(settled.amount===null?'Balance unavailable':formatPocketAssetAmount(settled.amount,'CASH')+' CASH'):address||!wallets.resolved?<PocketAmountShimmer/>:'Wallet unavailable'}</strong></div>
      <p className="mb-3 text-sm text-gray-600 dark:text-gray-400">World uses your Pocket Solana wallet. Winning payouts arrive in CASH.</p>
      {[{label:'Receive USDC',action:()=>setReceive(true)},{label:'Send USDC',action:onSend}].map(item=><button key={item.label} disabled={!address} onClick={item.action} className="flex min-h-12 w-full items-center justify-between text-sm font-semibold disabled:opacity-40">{item.label}<ChevronRight className="h-4 w-4"/></button>)}
    </>}
  </PocketBottomSheet>
}
