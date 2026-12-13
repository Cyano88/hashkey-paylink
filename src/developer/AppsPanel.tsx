import VerifiedMark,{verifiedLabel} from './VerifiedMark'
import AppTotals from './AppTotals'
import {useState} from 'react'
import { ArrowRight, AppWindow, Plus } from 'lucide-react'

type App = Parameters<typeof verifiedLabel>[0] & { capabilities?:string[]; removal?:{status:string}; id: string; name: string; website: string; settlementStatus: string; operationalStatus?: string }
export default function AppsPanel({workspace,business,apps, onOpen, onCreate, disabled}: {
  workspace?:string; business?:boolean; apps: App[]; onOpen: (id: string) => void; onCreate: (marketplace:boolean) => void; disabled: boolean
}) {
  const [showClosed,setShowClosed]=useState(false)
  const [category,setCategory]=useState<'Merchant'|'Marketplace'|null>(null)
  const available=apps.filter(app=>showClosed?app.removal?.status==='closed':!app.removal)
  const groups={
    Merchant:available.filter(app=>!app.capabilities?.length||app.capabilities.some(value=>value!=='marketplace_payments')),
    Marketplace:available.filter(app=>app.capabilities?.includes('marketplace_payments'))
  }
  const current=category??(groups.Merchant.length?'Merchant':groups.Marketplace.length?'Marketplace':'Merchant')
  const [search,setSearch]=useState('')
  const matches=business?groups[current]:available
  const listed=matches.filter(app=>(app.name+' '+(app.website||'')).toLowerCase().includes(search.trim().toLowerCase()))
  return <div>
    <header className="flex items-start justify-between gap-4">
      <div><h1 className="text-2xl font-semibold tracking-tight">Apps</h1><p className="mt-2 text-sm text-gray-500">{workspace||'Personal'} · {available.length} {showClosed?'closed ':''}{available.length===1?'app':'apps'}</p></div>
      {matches.length > 0 && <button disabled={disabled} onClick={()=>onCreate(!!business&&current==='Marketplace')} className="developer-primary shrink-0 whitespace-nowrap"><Plus className="h-4 w-4"/>Create app</button>}
    </header>
    {business&&<div className="mt-6">
      <nav aria-label="Business app category" className="app-settings-nav">
        {(['Merchant','Marketplace'] as const).map(name=><button key={name} type="button" aria-pressed={current===name} onClick={()=>setCategory(name)}>{name} ({groups[name].length})</button>)}
      </nav>
      <p className="text-sm text-gray-500">{current==='Merchant'?'Collect payments directly from your customers.':'Collect payments for multiple sellers and manage their balances.'}</p>
    </div>}
    {apps.some(app=>app.removal?.status==='closed')&&<label className="mt-6 flex items-center gap-2 text-sm text-gray-500"><input type="checkbox" checked={showClosed} onChange={e=>setShowClosed(e.target.checked)}/>Show closed apps</label>}
    {(apps.length>1||search)&&<input type="search" className="mt-5 min-h-11 w-full border border-gray-200 px-3 text-sm dark:border-white/10" aria-label="Search apps" placeholder="Search by app name or website" value={search} onChange={e=>setSearch(e.target.value)}/>}
    {!listed.length&&search.trim()?<p className="py-10 text-sm">No matching apps. <button className="underline" onClick={()=>setSearch('')}>Clear search</button></p>:!listed.length ? <section className="flex min-h-80 flex-col items-center justify-center text-center">
      <AppWindow className="h-8 w-8 text-gray-400"/>
      <h2 className="mt-5 text-xl font-semibold">{showClosed?'No closed apps':business?'Create a '+current.toLowerCase()+' app':'Create your first app'}</h2>
      <p className="mt-2 max-w-sm text-sm leading-6 text-gray-500">Accept payments with the Hash PayLink API.</p>
      <button disabled={disabled} onClick={()=>onCreate(!!business&&current==='Marketplace')} className="developer-primary mt-6"><Plus className="h-4 w-4"/>Create app</button>
    </section> : <div className="mt-8 grid gap-4 sm:grid-cols-2">{listed.map(app => <button key={app.id} disabled={disabled} onClick={()=>onOpen(app.id)} className="app-summary">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex items-center gap-1.5"><h2 className="truncate font-semibold">{app.name}</h2><VerifiedMark label={verifiedLabel(app)}/></div>
          <p className="mt-1 truncate text-xs text-gray-500">{app.website?.replace(/^https?:\/\//,'').replace(/\/$/,'') || 'Complete your app setup'}</p>
        </div>
        <ArrowRight size={17} className="mt-1 shrink-0 text-gray-400"/>
      </div>
      <span className="app-state" data-ready={!app.removal&&app.operationalStatus!=='suspended'&&app.settlementStatus==='ready'}>
        {app.removal?'Closed':app.operationalStatus==='suspended'?'Payments paused':app.settlementStatus==='ready'?'Configured':'Setup required'}
      </span>
      <AppTotals projectId={app.id}/>
    </button>)}</div>}
  </div>
}
