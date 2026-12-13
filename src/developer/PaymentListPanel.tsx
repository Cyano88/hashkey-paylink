import {AssetMark,HistoryFilter,networkNames} from './AssetMark'
import {Search,ChevronRight} from 'lucide-react'
import {MoneyText,MoneyAmount} from '../components/MoneyText'
import {merchantFeeTotal} from '../lib/merchantPaymentFees'
import {useLayoutEffect,useRef,useState} from 'react'
import {usePrivy} from '@privy-io/react-auth'
import {readActivityResponse} from './activityResponse'
type Payment={network?:string;merchantFees?:import('../lib/merchantPaymentFees').MerchantPaymentFees;merchantSettlement?:{amount:string;currency:string};recordId:string;product:string;amount:string;asset:string;status:string;note:string;createdAt:string;updatedAt:string;expiresAt?:string;transactions:string[];events:Array<{event:string;occurredAt:string;details:Record<string,string>}>}
type Page={payments:Payment[];nextCursor:string|null;coverage:string}
const empty:Page={payments:[],nextCursor:null,coverage:''}
const labels:Record<string,string>={paid:'Paid',pending:'Pending',expired:'Expired',processing:'Processing',failed:'Failed',refunded:'Refunded',unknown:'Status unavailable'}
export default function PaymentListPanel({projectId}:{projectId:string}){
 const {getAccessToken,user}=usePrivy(),[page,setPage]=useState<Page>(empty),[loading,setLoading]=useState(true),[error,setError]=useState(''),[reference,setReference]=useState(''),[filter,setFilter]=useState('')
 const [network,setNetwork]=useState(''),[asset,setAsset]=useState(''),[status,setStatus]=useState(''),[days,setDays]=useState('')
 const filtered=Boolean(network||asset||status||days)
 const generation=useRef(0)
 async function load(cursor?:string){
  const current=++generation.current
  setLoading(true);setError('')
  try{
   const token=await getAccessToken()
   if(!token)throw Error('Sign in again to view payments.')
   const query=new URLSearchParams({resource:'payments',projectId,limit:'50'})
   if(filter)query.set('recordId',filter)
   if(network)query.set('network',network)
   if(asset)query.set('asset',asset)
   if(status)query.set('status',status)
   if(days)query.set('since',new Date(Date.now()-Number(days)*86400000).toISOString())
   let next=cursor, data:Page=empty
   const found:Payment[]=[]
   for(let i=0;i<4;i++){
    if(current!==generation.current)return
    if(next)query.set('cursor',next)
    const response=await fetch('/api/developer-projects?'+query,{headers:{authorization:'Bearer '+token},cache:'no-store',signal:AbortSignal.timeout(20000)})
    data=await readActivityResponse(response)
    if(!Array.isArray(data.payments))throw Error('Payments could not be loaded.')
    found.push(...data.payments)
    next=data.nextCursor||undefined
    if(!next||!filtered||found.length>=50)break
   }
   if(current!==generation.current)return
   setPage(previous=>{
    const rows=new Map((cursor?previous.payments:[]).map(p=>[p.recordId,p]))
    for(const p of found)rows.set(p.recordId,p)
    return {...data,payments:Array.from(rows.values())}
   })
  }catch(e){if(current===generation.current)setError((e as Error).message)}
  finally{if(current===generation.current)setLoading(false)}
 }
 useLayoutEffect(()=>{setPage(empty);void load();return()=>{generation.current++}},[projectId,filter,user?.id,network,asset,status,days]) // eslint-disable-line react-hooks/exhaustive-deps
 function download(){const url=URL.createObjectURL(new Blob([JSON.stringify({projectId,exportedAt:new Date().toISOString(),scope:'loaded_payments',hasMore:Boolean(page.nextCursor),...page},null,2)],{type:'application/json'})),a=document.createElement('a');a.href=url;a.download=projectId+'-payments.json';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000)}
 return <div className="history-panel">
  <form className="history-controls" onSubmit={e=>{e.preventDefault();if(reference.trim()===filter)void load();else setFilter(reference.trim())}}>
   <div className="reference-box"><input type="search" id="payment-lookup" aria-label="Payment reference" maxLength={100} value={reference} onChange={e=>{setReference(e.target.value);if(!e.target.value)setFilter('')}} placeholder="Search by payment reference"/>
    <button aria-label="Search" disabled={loading}><Search size={18}/></button></div>
   <HistoryFilter title="All networks" kind="network" options={networkNames} value={network} change={setNetwork}/>
   <HistoryFilter title="All tokens" kind="asset" options={{USDC:'USDC',USDT:'USDT'}} value={asset} change={setAsset}/>
   <HistoryFilter title="All statuses" options={labels} value={status} change={setStatus}/>
   <HistoryFilter title="All time" options={{7:'Last 7 days',30:'Last 30 days',90:'Last 90 days'}} value={days} change={setDays}/>
  </form>
  {(filter||filtered)&&<button type="button" className="mt-3 text-sm text-blue-600" onClick={()=>{setNetwork('');setAsset('');setStatus('');setDays('');setFilter('');setReference('')}}>Clear filters</button>}
  <div className="mt-3 flex gap-5"><button disabled={loading} onClick={()=>void load()} className="min-h-11 text-sm font-medium">Refresh</button><button disabled={loading||!page.payments.length} onClick={download} className="min-h-11 text-sm font-medium">Export loaded payments</button></div>
  {error&&<p role="alert" className="mt-4 text-sm text-red-600">{error}</p>}
  {loading&&!page.payments.length?<div aria-label="Loading payments" role="status" className="mt-5 space-y-3">{[1,2,3].map(i=><div key={i} className="h-20 animate-pulse rounded-xl bg-gray-100 dark:bg-white/5"/>)}</div>:<div aria-busy={loading} className="mt-4 divide-y divide-gray-200 dark:divide-white/10">{!!page.payments.length&&<div className="payment-line payment-labels" aria-hidden="true"><span>Reference</span><span>Amount</span><span>Network</span><span>Status</span><span>Created</span></div>}{page.payments.map(payment=><details key={payment.recordId} className="py-4"><summary className="payment-line">
    <span className="min-w-0"><strong>{payment.product==='funding'?'Polymarket funding':'Checkout payment'}</strong><small className="block break-all text-gray-500">{payment.recordId}</small></span>
    <span><AssetMark name={payment.asset}/><MoneyAmount currency={payment.asset} amount={payment.amount}/></span>
    <span>{payment.network?<><AssetMark chain name={payment.network}/>{networkNames[payment.network]||payment.network}</>:'Not recorded'}</span>
    <span><span className={'account-payment-status status-'+payment.status}>{labels[payment.status]??'Status unavailable'}</span></span>
    <time dateTime={payment.createdAt}>{new Date(payment.createdAt).toLocaleString()}</time>
    <ChevronRight size={16}/></summary><div className="mt-4 rounded-xl bg-gray-50 p-4 text-sm dark:bg-white/5"><p>{payment.note}</p>{payment.merchantFees&&<dl className="mt-3 grid grid-cols-2 gap-2"><dt>Order total</dt><dd><MoneyAmount currency={payment.asset} amount={payment.amount}/></dd><dt>Fee</dt><dd><MoneyAmount currency={payment.asset} amount={merchantFeeTotal(payment.merchantFees,18)}/></dd><dt>Net proceeds</dt><dd><MoneyAmount currency={payment.asset} amount={payment.merchantFees.netAmount}/></dd>{payment.merchantSettlement&&<><dt>Local settlement</dt><dd><MoneyAmount currency={payment.merchantSettlement.currency} amount={payment.merchantSettlement.amount}/></dd></>}</dl>}{payment.expiresAt&&<p className="mt-2 text-xs text-gray-500">Payment window ends: {new Date(payment.expiresAt).toLocaleString()}</p>}{payment.transactions.map(tx=><p key={tx} className="mt-3 break-all font-mono text-xs text-gray-500">{tx}</p>)}<details className="mt-4"><summary className="cursor-pointer text-xs text-gray-500">Payment history</summary><ol className="mt-3 space-y-3">{payment.events.map((event,i)=><li key={i} className="text-xs text-gray-500">{event.event.replace(/[._]/g,' ')} · {new Date(event.occurredAt).toLocaleString()}</li>)}</ol></details></div></details>)}</div>}
  {!loading&&!error&&!page.nextCursor&&!page.payments.length&&<p className="py-12 text-center text-sm text-gray-500">{filtered?'No payments match these filters.':filter?'No payment found for this reference.':'Your payments will appear here.'}</p>}
  {page.nextCursor&&<button disabled={loading} className="developer-primary mt-5" onClick={()=>void load(page.nextCursor!)}>{page.payments.length?'Load more':'Search older payments'}</button>}
  {page.payments.some(p=>p.status==='unknown')&&<p className="mt-5 text-xs leading-5 text-gray-500">Some older requests do not have enough payment evidence to confirm their status.</p>}
 </div>
}
