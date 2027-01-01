import {AssetMark,networkNames} from './AssetMark'
import {PortalAmount} from './PortalAmount'
import {useEffect,useRef,useState} from 'react'
import {usePrivy} from '@privy-io/react-auth'
import ConnectAgent from './ConnectAgent'
import {SANDBOX_ASSETS,supportedSandboxPayment,SANDBOX_ENDPOINT,type SandboxSnapshot} from '../lib/developerSandbox'
import {copyToClipboard} from '../lib/utils'
const field='mt-2 h-11 w-full rounded-xl border border-gray-200 bg-transparent px-3 text-sm dark:border-white/10'
export default function SandboxPanel({profileId='personal'}:{profileId?:string}){
 const {getAccessToken}=usePrivy()
 const [snapshot,setSnapshot]=useState<SandboxSnapshot>({keys:[],payments:[]})
 const [loading,setLoading]=useState(true),[busy,setBusy]=useState(false),[error,setError]=useState('')
 const [unavailable,setUnavailable]=useState(false)
 const [secret,setSecret]=useState(''),[fixture,setFixture]=useState(''),[copied,setCopied]=useState(false)
 const [channel,setChannel]=useState('')
 const [commission,setCommission]=useState('2.5')
 const [form,setForm]=useState({title:'My first test payment',amount:'1.50',network:'base',asset:'USDC'})
 const lock=useRef(false),mounted=useRef(true),attempt=useRef({id:crypto.randomUUID(),reference:'order-'+crypto.randomUUID()})
 async function request(body?:Record<string,unknown>){
  const token=await getAccessToken();if(!token)throw Error('Sign in again to continue.')
  const response=await fetch(SANDBOX_ENDPOINT+'&profileId='+encodeURIComponent(profileId),{method:body?'POST':'GET',cache:'no-store',signal:AbortSignal.timeout(20000),headers:{authorization:`Bearer ${token}`,...(body?{'content-type':'application/json','idempotency-key':attempt.current.id}:{})},...(body?{body:JSON.stringify(body)}:{})})
  const data=await response.json().catch(()=>null)
  if(!response.ok||!data?.ok)throw Error(response.status===401?'Sign in again to use Sandbox.':typeof data?.error==='string'?data.error:'Sandbox is temporarily unavailable. Try again shortly.')
  return data
 }
 async function refresh(){const data=await request();if(!Array.isArray(data.payments)||!Array.isArray(data.keys)||data.payments.some((p:any)=>p.environment!=='test'||p.simulated!==true))throw Error('Sandbox returned an invalid response. Reload to try again.');if(mounted.current)setSnapshot(data)}
 async function load(){
  setLoading(true);setError('')
  try{await refresh();if(mounted.current)setUnavailable(false)}
  catch{if(mounted.current){setUnavailable(true);setError('Sandbox could not load your test payments and keys.')}}
  finally{if(mounted.current)setLoading(false)}
 }
 useEffect(()=>{mounted.current=true;void load();return()=>{mounted.current=false}},[]) // eslint-disable-line react-hooks/exhaustive-deps
 async function run(body:Record<string,unknown>){
  if(lock.current)return;lock.current=true;setBusy(true);setError('');setCopied(false)
  try{const data=await request(body);if(!mounted.current)return
   if(data.apiKey)setSecret(data.apiKey)
   if(body.action==='revoke-key'&&snapshot.keys.some(key=>key.id===body.keyId&&key.prefix===secret.slice(0,18)+'...'+secret.slice(-6)))setSecret('')
   if(data.fixture)setFixture(JSON.stringify(data.fixture,null,2))
   if(body.action==='create-checkout')attempt.current={id:crypto.randomUUID(),reference:'order-'+crypto.randomUUID()}
   try{await refresh()}catch{if(mounted.current)setError('Your change was saved. Refresh Sandbox to see the latest test data.')}
  }catch(e){if(mounted.current)setError(e instanceof TypeError||e instanceof DOMException?'Check your connection and reload Sandbox to confirm the result before trying again.':e instanceof Error?e.message:'Sandbox request failed.')}
  finally{lock.current=false;if(mounted.current)setBusy(false)}
 }
 const example=`const response = await fetch('https://app.hashpaylink.com${SANDBOX_ENDPOINT}', {
  method: 'POST',
  headers: {
    'X-API-Key': process.env.HASHPAYLINK_TEST_KEY,
    'Content-Type': 'application/json',
    'Idempotency-Key': 'test-order-1042-attempt-1'
  },
  body: JSON.stringify({action: 'create-checkout', title: 'Test order',
    amount: '1.50', network: 'base', asset: 'USDC', reference: 'order-1042'})
});
const {checkout} = await response.json();
// GET the same endpoint with &id=checkout.id to read its test status.
// POST {action: 'simulate', id: checkout.id, status: 'paid'} to finish it.`
 return <div className="space-y-8">
  <header><p className="text-xs font-semibold uppercase tracking-wider text-blue-600 dark:text-blue-300">Sandbox</p><h1 className="mt-2 text-3xl font-semibold">Test payments</h1><p className="mt-3 max-w-2xl text-sm leading-6 text-gray-500">Simulate a checkout and test your webhook handler. Each profile has separate test payments and keys.</p></header>
  <ConnectAgent/>
  <div className="rounded-xl bg-blue-50 p-4 text-sm leading-6 text-blue-900 dark:bg-blue-400/10 dark:text-blue-200">No money moves in Sandbox. Bank transfers, email receipts and live funding are disabled.</div>
  {error&&<p role="alert" className="text-sm text-red-600">{error}</p>}
  {loading?<div role="status" aria-label="Loading sandbox" className="h-48 animate-pulse rounded-xl bg-gray-100 dark:bg-white/5"/>:unavailable?<button className="developer-primary" onClick={()=>void load()}>Retry Sandbox</button>:<>
   <section><h2 className="text-lg font-semibold">1. Create a test payment</h2>
    <form onSubmit={e=>{e.preventDefault();void run({action:'create-checkout',...form,...(channel?{channel,network:'base',asset:'USDC',commissionBps:channel==='marketplace'?Math.round(Number(commission)*100):0}:{}),reference:attempt.current.reference})}}>
     <fieldset disabled={busy} className="mt-4 grid gap-4 sm:grid-cols-2">
      <div className="sm:col-span-2 flex flex-wrap gap-2" role="group" aria-label="Test payment type">{[['','Checkout'],['xpay','XPay'],['link','Pay link'],['api','API checkout'],['marketplace','Marketplace']].map(([value,label])=><button type="button" key={value} aria-pressed={channel===value} onClick={()=>setChannel(value)} className={'rounded-full border px-4 py-2 text-sm '+(channel===value?'bg-black text-white dark:bg-white dark:text-black':'border-gray-200 dark:border-white/10')}>{label}</button>)}</div>
      <label className="text-sm">Description<input required maxLength={100} className={field} value={form.title} onChange={e=>setForm({...form,title:e.target.value})}/></label>
      <label className="text-sm">Amount<input required inputMode="decimal" className={field} value={form.amount} onChange={e=>setForm({...form,amount:e.target.value})}/></label>
      {channel?<><p className="text-sm text-gray-500">Pocket Cash - Simulated Base USDC</p>{channel==='marketplace'&&<label className="text-sm">Marketplace commission (%)<input type="number" className={field} required min="0" max="99.99" step="0.01" value={commission} onChange={e=>setCommission(e.target.value)}/></label>}</>:<><label className="text-sm">Network<span className="relative block"><span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2"><AssetMark chain name={form.network}/></span><select className={field+' pl-11'} value={form.network} onChange={e=>setForm({...form,network:e.target.value,asset:SANDBOX_ASSETS[e.target.value][0]})}>{Object.keys(SANDBOX_ASSETS).map(n=><option key={n} value={n}>{networkNames[n]??n}</option>)}</select></span></label>
      <label className="text-sm">Asset<span className="relative block"><span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2"><AssetMark name={form.asset}/></span><select className={field+(['USDC','USDT'].includes(form.asset)?' pl-11':'')} value={form.asset} onChange={e=>setForm({...form,asset:e.target.value})}>{SANDBOX_ASSETS[form.network].map(a=><option key={a}>{a}</option>)}</select></span></label>
     </>}</fieldset><button disabled={busy} className="developer-primary mt-5">Create test payment</button>
    </form>
    <div className="mt-5 space-y-3">{snapshot.payments.filter(supportedSandboxPayment).slice(0,20).map(p=><article key={p.id} className="rounded-xl border border-gray-200 p-4 dark:border-white/10"><div className="flex flex-wrap items-center justify-between gap-2"><h3 className="text-sm font-semibold break-all">{p.title}</h3><span className="text-sm"><PortalAmount currency={p.asset} amount={p.amount}/></span></div><p className="mt-1 text-xs text-gray-500">{networkNames[p.network]??p.network} · Test · {p.status}</p><p className="mt-2 break-all font-mono text-xs text-gray-400">{p.id}</p>{p.business&&<div className="mt-3 space-y-1 text-sm">
      <p>{{xpay:'XPay',link:'Pay link',api:'API checkout',marketplace:'Marketplace'}[p.business.channel]} / Fee {p.business.fee} USDC / Payer total {p.business.total} USDC</p>
      {p.business.stage!=='unfunded'&&p.business.balances.map(b=><p key={b.role}>{b.role==='commission'?'Commission':p.business?.channel==='marketplace'?'Seller':'Merchant'} / {p.business?.stage==='pending'?b.pending+' USDC pending':b.available+' USDC available'}</p>)}
      {p.business.payout&&<p>Test withdrawal / {p.business.payout}</p>}
      {p.business.stage==='available'&&!p.business.payout&&<button disabled={busy} className="min-h-11 font-medium underline" onClick={()=>void run({action:'simulate-withdrawal',id:p.id,status:'reserved'})}>Reserve test withdrawal</button>}
      {p.business.payout==='reserved'&&<div className="flex flex-wrap gap-4">{['settled','failed'].map(status=><button key={status} disabled={busy} className="min-h-11 underline" onClick={()=>void run({action:'simulate-withdrawal',id:p.id,status})}>Simulate {status}</button>)}</div>}
      {p.business.stage==='pending'&&<button disabled={busy} className="min-h-11 font-medium underline" onClick={()=>void run({action:'release',id:p.id})}>Simulate release</button>}
    </div>}{['pending','processing'].includes(p.status)?<div className="mt-3 flex flex-wrap gap-3">{(['processing','paid','failed','expired'] as const).filter(s=>s!==p.status).map(s=><button type="button" key={s} disabled={busy} onClick={()=>void run({action:'simulate',id:p.id,status:s})} className="min-h-11 rounded-lg border border-gray-200 px-3 text-xs font-medium dark:border-white/10">Simulate {s}</button>)}</div>:p.status==='paid'&&<button disabled={busy} onClick={()=>void run({action:'webhook-fixture',id:p.id})} className="mt-3 min-h-11 text-sm underline">Get signed webhook fixture</button>}</article>)}{!snapshot.payments.length&&<p className="text-sm text-gray-500">Your test payments will appear here.</p>}</div>
   </section>
   {fixture&&<section><h2 className="font-semibold">Signed fixture</h2><p className="mt-2 text-sm leading-6 text-gray-500">Use this test secret, exact payload and headers with your local webhook handler. The timestamp is fresh; generate another fixture if it expires. Nothing has been sent to your production webhook.</p><pre className="mt-4 max-h-80 overflow-auto rounded-xl bg-gray-950 p-4 text-xs text-white">{fixture}</pre><button className="mt-2 min-h-11 text-sm underline" onClick={()=>void copyToClipboard(fixture)}>Copy fixture</button></section>}
   <section className="border-t border-gray-200 pt-7 dark:border-white/10"><h2 className="text-lg font-semibold">2. Connect your backend</h2><p className="mt-2 text-sm text-gray-500">Test keys belong to this profile and work only with the sandbox endpoint below. Keep them on your server.</p><button disabled={busy} onClick={()=>void run({action:'create-key'})} className="developer-primary mt-4">Create sandbox key</button>
    {secret&&<div className="mt-4 rounded-xl border border-gray-200 p-4 dark:border-white/10"><p className="text-sm font-medium">Copy this key now. It will not be shown again.</p><code className="mt-3 block break-all text-xs">{secret}</code><button className="mt-2 min-h-11 text-sm underline" onClick={async()=>{await copyToClipboard(secret);setCopied(true)}}>{copied?'Copied':'Copy key'}</button></div>}
    <div className="mt-4 space-y-2">{snapshot.keys.filter(k=>!k.revokedAt).map(k=><div key={k.id} className="flex items-center justify-between gap-3 text-sm"><code>{k.prefix}…</code><button disabled={busy} onClick={()=>void run({action:'revoke-key',keyId:k.id})} className="min-h-11 text-red-600">Revoke</button></div>)}</div>
    <pre className="mt-5 overflow-auto rounded-xl bg-gray-950 p-4 text-xs leading-6 text-white">{example}</pre>
   </section>
   <section className="border-t border-gray-200 pt-7 dark:border-white/10"><h2 className="text-lg font-semibold">3. Move to production</h2><p className="mt-2 text-sm leading-6 text-gray-500">Turn on Production in the menu and create an app. Set up receiving accounts in Payment options. Complete Basic verification for a personal account or business verification for a company, then create a live API key. Live payments use real funds and may incur fees.</p><a href="https://docs.hashpaylink.com/docs/getting-started" className="mt-3 inline-flex min-h-11 items-center text-sm underline">Read the production integration guide</a></section>
  </>}
 </div>
}
