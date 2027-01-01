/// <reference types="vite/client" />
import {useState,useRef} from 'react'
import {ChevronDown, Copy, Check} from 'lucide-react'
import {copyToClipboard} from '../lib/utils'
import codex from './agent-icons/codex-color.svg'
import claude from './agent-icons/claude.svg'
import cursor from './agent-icons/cursor.svg'
import {usePrivy} from '@privy-io/react-auth'

const agents=[['Codex',codex],['Claude Code',claude],['Cursor',cursor]] as const
const endpoint='https://developer.hashpaylink.com/api/mcp'

function Icon({index}:{index:number}){
 return <img alt="" width={22} height={22} src={agents[index][1]} className={index===2?'dark:invert':''}/>
}
function Snippet({text,label}:{text:string;label:string}){
 const [state,set]=useState('')
 return <div className="mt-2 flex items-start gap-2 rounded-xl bg-gray-100 p-3 dark:bg-white/5">
  <code className="min-w-0 flex-1 whitespace-pre-wrap [overflow-wrap:anywhere] text-[11px] leading-5 sm:text-xs">{text}</code>
  <button type="button" aria-label={'Copy '+label} className="shrink-0 p-1" onClick={async()=>{
   try{await copyToClipboard(text);set('Copied')}catch{set('Select text')}
   setTimeout(()=>set(''),2000)
  }}>{state==='Copied'?<Check size={16}/>:state||<Copy size={16}/>}</button>
 </div>
}
type App={id:string;checkoutMode:string;productionAccess?:boolean;settlementStatus:string;operationalStatus?:string;capabilities:string[]}
function RenderSetup({app}:{app:App}){
 const [service,setService]=useState('')
 const [create,setCreate]=useState(false)
 if(app.checkoutMode!=='human'||!app.capabilities.includes('hosted_checkout'))return null
 const ready=app.productionAccess&&app.settlementStatus==='ready'&&app.operationalStatus!=='suspended'
 const valid=/^srv-[a-z0-9]{8,40}$/.test(service)
 return <details className="border-t border-gray-200 pt-3 dark:border-white/10">
  <summary className="cursor-pointer font-medium">Production on Render</summary>
  {!ready?<p className="mt-3">Complete verification and checkout setup before creating a production key.</p>:<>
   <p className="my-3">Your agent can prepare instructions. Approve production access separately in your own terminal with Hash PayLink CLI 0.4.0.</p>
   <label className="block">Render backend service ID
    <input className="mt-1 block w-full rounded-xl border border-gray-200 bg-transparent px-3 py-2 dark:border-white/10" placeholder="srv-..." autoComplete="off" maxLength={44} value={service} onChange={e=>setService(e.target.value.trim())}/>
   </label>
   {service&&!valid&&<p role="alert">Enter the public service ID only.</p>}
   <label className="my-3 flex items-center gap-2"><input type="checkbox" checked={create} onChange={e=>setCreate(e.target.checked)}/>Allow checkout creation</label>
   <p>Read checkout status{create?' and create checkouts':''} for 30 days. Keep your Render key in your local terminal environment.</p>
   {valid&&<><p className="mt-3 font-medium">Ask your connected agent</p>
    <Snippet key={service+create} label="Render setup prompt" text={'Run prepare_render_setup for projectId '+app.id+', serviceId '+service+', allowCreate '+create+' and days 30. Show the plan only.'}/></>}
   <p className="mt-3 text-xs leading-5">Saving a key does not deploy the service. Manage issued keys in API keys, even after disconnecting an agent.</p>
  </>}
 </details>
}
export default function ConnectAgent({app}:{app?:App}){
 const [agent,select]=useState(0)
 const {getAccessToken,user}=usePrivy()
 type Connection={id:string;name:string;profile:string;expiresAt:number}
 const [list,setList]=useState<{owner?:string;rows:Connection[]}>()
 const [selected,setSelected]=useState('')
 const [loading,setLoading]=useState(false)
 const revision=useRef(0)
 const rows=list?.owner===user?.id?list?.rows:undefined
 async function refresh(){
  const current=++revision.current
  setLoading(true)
  setSelected('')
  setStatus('')
  try{
   const data=await manage({action:'connections'})
   if(!Array.isArray(data.connections))throw Error()
   if(current===revision.current)setList({owner:user?.id,rows:data.connections})
  }catch{if(current===revision.current){setList(undefined);setStatus('Could not load connections. Try again.')}}
  finally{if(current===revision.current)setLoading(false)}
 }
 const [status,setStatus]=useState('')
 const config=['codex mcp add hashpaylink --url '+endpoint,'claude mcp add --transport http hashpaylink '+endpoint,JSON.stringify({mcpServers:{hashpaylink:{url:endpoint}}},null,2)][agent]
 const cursorLink='cursor://anysphere.cursor-deeplink/mcp/install?name=hashpaylink&config='+encodeURIComponent(btoa(JSON.stringify({url:endpoint})))
 async function manage(body:{action:string;id?:string}){
  const token=await getAccessToken()
  if(!token)throw Error()
  const res=await fetch('/api/mcp/consent',{method:'POST',headers:{authorization:'Bearer '+token,'content-type':'application/json'},body:JSON.stringify(body)})
  if(!res.ok)throw Error()
  return res.json()
 }
 async function disconnect(id?:string){
  setStatus('Disconnecting...')
  try{
   if(!(await manage(id?{action:'revoke',id}:{action:'disconnect'})).ok)throw Error()
   setList({owner:user?.id,rows:id?(rows||[]).filter(row=>row.id!==id):[]})
   setSelected('')
   setStatus(id?'Agent disconnected.':'All agents disconnected.')
  }catch{setStatus('Could not disconnect. Try again.')}
 }
 const busy=loading||status==='Disconnecting...'
 return <details onToggle={e=>{if(e.currentTarget.open&&!busy)void refresh()}} className="group mb-5 rounded-2xl border border-gray-200 bg-white text-gray-950 dark:border-white/10 dark:bg-white/[.03] dark:text-white">
  <summary className="flex min-h-16 cursor-pointer list-none items-center gap-3 px-4 py-3 text-sm font-semibold [&::-webkit-details-marker]:hidden">
   <span className="flex -space-x-1 group-open:hidden">{agents.map(([name],i)=><span key={name} className="grid h-8 w-8 place-items-center rounded-full border border-gray-100 bg-white dark:border-white/10 dark:bg-neutral-900"><Icon index={i}/></span>)}</span>
   Connect AI agent<ChevronDown size={17} className="ml-auto transition-transform group-open:rotate-180"/>
  </summary>
  <div className="space-y-4 px-4 pb-5 text-sm leading-6">
   <div className="grid grid-cols-3 gap-2">{agents.map(([name],i)=><button type="button" key={name} aria-pressed={agent===i} onClick={()=>select(i)}
    className="flex min-w-0 flex-col items-center gap-2 rounded-xl border border-gray-200 py-3 text-xs font-medium aria-pressed:border-current dark:border-white/10 dark:aria-pressed:border-current sm:flex-row sm:justify-center">
    <Icon index={i}/>{name}</button>)}</div>
   <p>Test payments without sharing API keys.</p>
   {agent===2?<a className="developer-primary flex min-h-11 items-center justify-center" href={cursorLink}>Open in Cursor</a>:<div>
    Run in your terminal
    <Snippet key={config} text={config} label="agent setup"/>
   </div>}
   <p className="text-gray-600 dark:text-gray-400">{['If sign-in does not open, run codex mcp login hashpaylink.','Open /mcp in Claude Code and select hashpaylink.','Enable Hash PayLink in Cursor MCP settings.'][agent]} Choose a sandbox profile and approve access.</p>
   <section className="border-t border-gray-200 pt-2 dark:border-white/10">
    <div className="flex items-center justify-between"><h3 className="font-semibold">Connected agents</h3>
     <button type="button" className="min-h-11 text-xs" disabled={busy} onClick={()=>void refresh()}>{loading?'Loading?':'Refresh'}</button></div>
    {!loading&&rows?.length===0&&<p className="text-gray-500">No agents connected.</p>}
    {rows?.map(row=><div key={row.id} className="flex flex-wrap items-center justify-between gap-2 border-t border-gray-100 py-3 dark:border-white/10">
     <div className="min-w-0 flex-1"><p className="truncate font-semibold" dir="auto">{row.name}</p>
      <p className="break-words text-xs leading-5 text-gray-600 dark:text-gray-400">{row.profile} ? Expires {new Date(row.expiresAt).toLocaleDateString(undefined,{month:'short',day:'numeric',year:'numeric'})}</p></div>
     {selected===row.id?<div className="flex w-full items-center gap-5">
       <button type="button" disabled={busy} className="min-h-11 text-red-600 dark:text-red-400" onClick={()=>void disconnect(row.id)}>Confirm disconnect</button>
       <button type="button" disabled={busy} onClick={()=>setSelected('')}>Cancel</button></div>:
      <button type="button" disabled={busy} className="min-h-11 text-xs font-medium" onClick={()=>{setStatus('');setSelected(row.id)}}>Disconnect</button>}
    </div>)}
    {status!=='confirm'&&<p role="status">{status}</p>}
   </section>
   {app&&<RenderSetup key={app.id} app={app}/>}
   <details><summary className="cursor-pointer font-medium">Advanced</summary>
    <Snippet label="server URL" text={endpoint}/>
    {agent===2&&<><p className="mt-3">Manual Cursor configuration</p><Snippet text={config} label="agent setup"/></>}
    {status==='confirm'?<div className="mt-4"><p>Disconnect agents from all your sandbox profiles?</p>
     <button type="button" className="mr-5 min-h-11 text-red-600" onClick={()=>void disconnect()}>Disconnect all</button>
     <button type="button" onClick={()=>setStatus('')}>Cancel</button></div>:<button type="button" className="min-h-11" disabled={busy} onClick={()=>{setSelected('');setStatus('confirm')}}>Disconnect all agents</button>}
   </details>
  </div>
 </details>
}
