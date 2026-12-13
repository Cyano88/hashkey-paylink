import AppTotals from './AppTotals'
import {useState} from 'react'
import { ArrowRight, AppWindow, Plus } from 'lucide-react'

type App = { capabilities?:string[]; removal?:{status:string}; id: string; name: string; website: string; settlementStatus: string; operationalStatus?: string }
export default function AppsPanel({business,apps, onOpen, onCreate, disabled}: {
  business?:boolean; apps: App[]; onOpen: (id: string) => void; onCreate: (marketplace:boolean) => void; disabled: boolean
}) {
  const [showClosed,setShowClosed]=useState(false)
  const [category,setCategory]=useState<'Merchant'|'Marketplace'|null>(null)
  const available=apps.filter(app=>showClosed?app.removal?.status==='closed':!app.removal)
  const groups={
    Merchant:available.filter(app=>!app.capabilities?.length||app.capabilities.some(value=>value!=='marketplace_payments')),
    Marketplace:available.filter(app=>app.capabilities?.includes('marketplace_payments'))
  }
  const current=category??(groups.Merchant.length?'Merchant':groups.Marketplace.length?'Marketplace':'Merchant')
  const listed=business?groups[current]:available
  return <div>
    <header className="flex items-start justify-between gap-4">
      <div><h1 className="text-2xl font-semibold tracking-tight">Apps</h1><p className="mt-2 text-sm text-gray-500">Manage payments for your apps.</p></div>
      {listed.length > 0 && <button disabled={disabled} onClick={()=>onCreate(!!business&&current==='Marketplace')} className="developer-primary shrink-0 whitespace-nowrap"><Plus className="h-4 w-4"/>Create app</button>}
    </header>
    {business&&<div className="mt-6">
      <nav aria-label="Business app category" className="app-settings-nav">
        {(['Merchant','Marketplace'] as const).map(name=><button key={name} type="button" aria-pressed={current===name} onClick={()=>setCategory(name)}>{name} ({groups[name].length})</button>)}
      </nav>
      <p className="text-sm text-gray-500">{current==='Merchant'?'Collect payments directly from your customers.':'Collect payments for multiple sellers and manage their balances.'}</p>
    </div>}
    {apps.some(app=>app.removal?.status==='closed')&&<label className="mt-6 flex items-center gap-2 text-sm text-gray-500"><input type="checkbox" checked={showClosed} onChange={e=>setShowClosed(e.target.checked)}/>Show closed apps</label>}
    {!listed.length ? <section className="flex min-h-80 flex-col items-center justify-center text-center">
      <AppWindow className="h-8 w-8 text-gray-400"/>
      <h2 className="mt-5 text-xl font-semibold">{showClosed?'No closed apps':business?'Create a '+current.toLowerCase()+' app':'Create your first app'}</h2>
      <p className="mt-2 max-w-sm text-sm leading-6 text-gray-500">Accept payments with the Hash PayLink API.</p>
      <button disabled={disabled} onClick={()=>onCreate(!!business&&current==='Marketplace')} className="developer-primary mt-6"><Plus className="h-4 w-4"/>Create app</button>
    </section> : <div className="mt-8 grid gap-4 sm:grid-cols-2">{listed.map(app => <button key={app.id} disabled={disabled} onClick={()=>onOpen(app.id)} className="group rounded-2xl border border-gray-200 p-5 text-left transition hover:border-gray-400    dark:border-white/10 dark:hover:border-white/30">
      <div className="flex items-center justify-between gap-3"><h2 className="truncate font-semibold">{app.name}</h2><ArrowRight className="h-4 w-4 shrink-0 text-gray-400"/></div>
      <p className="mt-2 truncate text-sm text-gray-500">{app.website || 'Complete your app setup'}</p>
      <AppTotals projectId={app.id}/>
      <p className="mt-6 flex items-center gap-2 text-xs text-gray-500"><span className={'h-1.5 w-1.5 rounded-full '+(app.operationalStatus==='suspended'?'bg-red-500':app.settlementStatus==='ready'?'bg-emerald-500':'bg-amber-400')}/>{app.removal?'Closed':app.operationalStatus==='suspended'?'Payments paused':app.settlementStatus==='ready'?'Configured':'Setup required'}</p>
    </button>)}</div>}
  </div>
}
