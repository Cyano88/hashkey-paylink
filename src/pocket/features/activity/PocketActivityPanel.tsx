import PocketActivityList from '../../components/PocketActivityList'
import usePocketIdentity from '../../hooks/usePocketIdentity'
import usePocketProfile from '../../hooks/usePocketProfile'
import { useSearchParams } from 'react-router-dom'
import PocketDateField from '../../components/PocketDateField'
import { currentPocketActivityRow } from '../../lib/pocketActivityPresentation'
import { pocketActivityArchiveKey } from '../../lib/pocketActivityArchive'
import { useEffect, useState, type ReactNode } from 'react'
import { Filter, Deposit } from '../../components/PocketIcons'
import type { PocketActivityRow } from '../../models/pocketActivity'
import { isIncomingPosPayment, isOutgoingPosPurchase, personalPocketActivity } from '../../lib/pocketPurchaseKind'
import { isPocketSwap, pocketActivityStatus } from '../../lib/pocketReceipt'
import PocketActivityReceipt from '../../components/PocketActivityReceipt'
import PocketBridgeActivityDetails from '../../components/PocketBridgeActivityDetails'
import type { PocketPendingBridge } from '../../lib/pocketPendingBridge'
import PocketBottomSheet from '../../components/PocketBottomSheet'
import { downloadPocketStatement } from '../../lib/pocketStatement'
import { paymentReceiptOutcome } from '../../../lib/paymentReceiptPdf'
import PocketRecentActivitySkeleton from '../../components/PocketRecentActivitySkeleton'

export type { PocketActivityRow } from '../../models/pocketActivity'
export type PocketActivityView = 'all' | 'purchases' | 'bank' | 'pos' | 'collections'
type Category = 'stock-buy' | 'stock-sell' | 'all' | 'bank' | 'bills' | 'pos' | 'requests' | 'purchases' | 'wallet' | 'earn'
type Props = {stockTradesOnly?:boolean;collectionTitle?:string;collectionId?:string;renderHeader?:(actions:ReactNode)=>ReactNode;incomingPos?:boolean;rail?:'stablecoins'|'xstocks';hideHeading?:boolean;archivedKeys?:string[];view:PocketActivityView;rows:PocketActivityRow[];authenticated:boolean;busy:boolean;error:string;onRefund:(id:string)=>Promise<string>;onBridgeCheck?:(bridge:PocketPendingBridge)=>Promise<void>;bridgeChecking?:(id:string)=>boolean;bridgeMessages?:Record<string,string>;onNewBridge?:()=>void}
const categories: Array<[Category,string]> = [['all','All transactions'],['bank','Bank transfers'],['bills','Bills'],['pos','POS purchases'],['requests','Requests'],['purchases','Other purchases'],['wallet','Stablecoins and swaps'],['earn','Earn']]
export function pocketTransactionCategory(row: PocketActivityRow): Category {
  const source = String(row.source || '').toLowerCase().replace(/_/g,'-')
  if (isOutgoingPosPurchase(row) || isIncomingPosPayment(row)) return 'pos'
  if (source === 'earn-deposit' || source === 'earn-withdraw') return 'earn'
  if (source === 'xpay') return 'purchases'
  if (source === 'bills') return 'bills'
  if (source === 'request' || source === 'collection') return 'requests'
  if (source.startsWith('bank-') || row.settlementType?.toLowerCase() === 'instant_fiat') return 'bank'
  if (isPocketSwap(row) || source.startsWith('wallet-') || row.settlementType?.startsWith('wallet_')) return 'wallet'
  return 'purchases'
}
function initialCategory(view:PocketActivityView):Category {return view === 'bank' ? 'bank' : view === 'collections' ? 'requests' : view === 'purchases' ? 'bills' : 'all'}
export default function PocketActivityPanel({stockTradesOnly=false,collectionTitle,collectionId,renderHeader,incomingPos=false,rail='stablecoins',hideHeading=false,archivedKeys=[],view,rows,authenticated,busy,error,onRefund,onBridgeCheck,bridgeChecking,bridgeMessages,onNewBridge}:Props) {
  const identity = usePocketIdentity()
  const profileState = usePocketProfile({ authenticated: identity.authenticated, email: identity.email, getAccessToken: identity.getAccessToken })
  const account = identity.authenticated && profileState.profile?.email?.trim().toLowerCase() === identity.email.trim().toLowerCase() ? profileState.profile : null
  const filterTitle=stockTradesOnly?'Filter stock activity':'Filter transactions'
  const availableCategories:Array<[Category,string]> = stockTradesOnly ? [['all','All trades'],['stock-buy','Buys'],['stock-sell','Sells']] : (incomingPos || collectionId) ? ([['all','All payments']] as Array<[Category,string]>) : rail==='xstocks' ? ([['all','All transactions'],['wallet','Transfers'],['requests','Requests'],['purchases','XPay']] as Array<[Category,string]>) : categories
  const [category,setCategory] = useState<Category>(()=>initialCategory(view))
  const [period,setPeriod] = useState({from:'',to:''})
  const [status,setStatus] = useState('all')
  const [draft,setDraft] = useState({category:initialCategory(view),status:'all',from:'',to:''})
  const [statementOpen,setStatementOpen] = useState(false)
  const [exporting,setExporting] = useState(false)
  const [statementPeriod,setStatementPeriod]=useState({from:'',to:''})
  const [statementKind,setStatementKind]=useState<'all'|'local'>('all')
  const [statementFormat,setStatementFormat]=useState<'pdf'|'csv'>('pdf')
  const [exportError,setExportError] = useState('')
  const [filterOpen,setFilterOpen] = useState(false)
  const [selected,setSelected] = useState<PocketActivityRow|null>(null)
  const [searchParams,setSearchParams]=useSearchParams()
  const receiptReference=searchParams.get('receipt')
  const closeReceipt=()=>{
    setSelected(null)
    if(receiptReference){const next=new URLSearchParams(searchParams);next.delete('receipt');setSearchParams(next,{replace:true})}
  }

  useEffect(()=>{setCategory(initialCategory(view))},[view])
  const transactions=(stockTradesOnly?rows.filter(row=>row.source==='stock-buy'||row.source==='stock-sell'):collectionId?rows:incomingPos?rows.filter(isIncomingPosPayment):personalPocketActivity(rows)).slice().sort((a,b)=>b.ts-a.ts)
  const visible=transactions.filter(row=>{
    const date=new Date(row.ts)
    const day=Number.isFinite(date.getTime())?date.getFullYear()+'-'+String(date.getMonth()+1).padStart(2,'0')+'-'+String(date.getDate()).padStart(2,'0'):''
    return !archivedKeys.includes(pocketActivityArchiveKey(row)) && (category==='all'||(stockTradesOnly?row.source:pocketTransactionCategory(row))===category)
      &&(status==='all'||paymentReceiptOutcome({status:pocketActivityStatus(row)}).state===status)
      &&(!period.from||!!day&&day>=period.from)&&(!period.to||!!day&&day<=period.to)
  })
  const activeFilters=category!=='all'||status!=='all'||!!period.from||!!period.to
  const openFilters=()=>{setDraft({category,status,...period});setFilterOpen(true)}
  const exportStatement=async()=>{
    if(exporting)return
    setExporting(true);setExportError('')
    try{await downloadPocketStatement(transactions,statementFormat,{...statementPeriod,accountName:account?.resolvedName || [account?.firstName,account?.lastName].filter(Boolean).join(" "),pocketId:account?.pocketId,kind:statementKind,includeBusiness:!!collectionId||incomingPos,title:collectionId?'Collection statement':incomingPos?'XPay statement':stockTradesOnly?'Stock trades statement':rail==='xstocks'?'XStocks statement':'Pocket statement',scope:collectionId?collectionTitle||'Collection payments':incomingPos?'XPay payments':stockTradesOnly?'Stock trades':rail==='xstocks'?'XStocks activity':statementKind==='local'?'Bank transfers & bills':'All activity'});setStatementOpen(false)}
    catch(reason){if(!(reason instanceof Error&&reason.name==='AbortError'))setExportError('Your statement could not be saved. Please try again.')}
    finally{setExporting(false)}
  }
  const selectedRow=currentPocketActivityRow(selected || (receiptReference ? rows.find(row=>[row.eventId,row.receiptId,row.providerReference,row.bankOrderId,row.txHash].includes(receiptReference)) || null : null), rows)
  if(!authenticated)return <>{renderHeader?.(null)}<p className="py-12 text-center text-sm text-gray-500 dark:text-gray-400">Sign in to view your transactions.</p></>
  const actions=<div className="flex items-center">
    <button type="button" aria-label={filterTitle} aria-expanded={filterOpen} onClick={openFilters} className="relative flex h-11 w-11 items-center justify-center rounded-full"><Filter className="h-5 w-5"/>{activeFilters&&<span aria-label="Filters active" className="absolute right-2 top-2 h-1.5 w-1.5 rounded-full bg-emerald-500"/>}</button>
    <button type="button" aria-label={stockTradesOnly?"Download stock statement":"Download statement"} onClick={()=>{setExportError('');setStatementPeriod({from:'',to:''});setStatementKind('all');setStatementFormat('pdf');setStatementOpen(true)}} className="flex h-11 w-11 items-center justify-center rounded-full"><Deposit className="h-5 w-5"/></button>
  </div>
  return <div className="space-y-4">
    {renderHeader?renderHeader(actions):<header className="relative flex min-h-14 items-center justify-center">
      {!hideHeading&&<h1 className="text-base font-black">Activity</h1>}
      <div className="absolute right-0">{actions}</div>
    </header>}
    {activeFilters&&<div className="flex items-center justify-between text-xs text-gray-500 dark:text-gray-400"><span>{visible.length} {stockTradesOnly?'trades':'transactions'}</span><button type="button" onClick={()=>{setCategory('all');setStatus('all');setPeriod({from:'',to:''})}} className="min-h-10 px-2 font-semibold">Clear filters</button></div>}
    {filterOpen&&<PocketBottomSheet title={filterTitle} onClose={()=>setFilterOpen(false)}>
      <h2 className="mb-6 text-center text-base font-bold">{filterTitle}</h2>
      <div className="space-y-5">
        <fieldset><legend className="mb-3 text-xs font-semibold text-gray-500 dark:text-gray-400">{stockTradesOnly?'Trade type':'Category'}</legend><div className="flex flex-wrap gap-2">{availableCategories.map(([key,label])=><button key={key} type="button" aria-pressed={draft.category===key} onClick={()=>setDraft(value=>({...value,category:key}))} className={`min-h-10 rounded-full px-4 text-xs font-medium ${draft.category===key?'bg-gray-950 text-white dark:bg-white dark:text-gray-950':'bg-gray-100 dark:bg-[#222]'}`}>{label}</button>)}</div></fieldset>
        {!stockTradesOnly&&<fieldset><legend className="mb-3 text-xs font-semibold text-gray-500 dark:text-gray-400">Status</legend><div className="flex flex-wrap gap-2">{[['all','All statuses'],['successful','Successful'],['pending','Pending'],['failed','Failed'],['reversed','Reversed']].map(([key,label])=><button key={key} type="button" aria-pressed={draft.status===key} onClick={()=>setDraft(value=>({...value,status:key}))} className={`min-h-10 rounded-full px-4 text-xs font-medium ${draft.status===key?'bg-gray-950 text-white dark:bg-white dark:text-gray-950':'bg-gray-100 dark:bg-[#222]'}`}>{label}</button>)}</div></fieldset>}
        <div className="grid grid-cols-2 gap-3">{(['from','to'] as const).map(key=><PocketDateField key={key} label={key==='from'?'From':'To'} value={draft[key]} onChange={date=>setDraft(value=>({...value,[key]:date}))}/>)}</div>
        {draft.from&&draft.to&&draft.from>draft.to&&<p role="alert" className="text-xs text-red-500">Choose an end date on or after the start date.</p>}
        <div className="flex gap-3"><button type="button" onClick={()=>setDraft({category:'all',status:'all',from:'',to:''})} className="h-12 flex-1 rounded-full bg-gray-100 text-sm font-semibold dark:bg-[#222]">Reset</button><button type="button" disabled={!!draft.from&&!!draft.to&&draft.from>draft.to} onClick={()=>{setCategory(draft.category);setStatus(draft.status);setPeriod({from:draft.from,to:draft.to});setFilterOpen(false)}} className="pocket-cta-primary flex-1">Apply filters</button></div>
      </div>
    </PocketBottomSheet>}
    {statementOpen&&<PocketBottomSheet title={stockTradesOnly?"Download stock statement":"Download statement"} onClose={()=>setStatementOpen(false)} dismissible={!exporting}>
      <h2 className="mb-4 text-center text-base font-bold">{stockTradesOnly?'Download stock statement':'Download statement'}</h2>
      {!collectionId&&!incomingPos&&rail==='stablecoins'&&<fieldset className="mb-5"><legend className="mb-2 text-xs text-gray-500">Include</legend><div className="flex gap-2">{(['all','local'] as const).map(kind=><button key={kind} type="button" disabled={exporting} aria-pressed={statementKind===kind} onClick={()=>setStatementKind(kind)} className={'min-h-11 flex-1 rounded-xl px-3 text-xs font-semibold '+(statementKind===kind?'bg-black text-white dark:bg-white dark:text-black':'bg-gray-100 dark:bg-[#222]')}>{kind==='all'?'All activity':'Bank transfers & bills'}</button>)}</div></fieldset>}
      <div className="grid grid-cols-2 gap-3">{(['from','to'] as const).map(key=><PocketDateField key={key} label={key==='from'?'From':'To'} value={statementPeriod[key]} onChange={date=>setStatementPeriod(value=>({...value,[key]:date}))}/>)}</div>
      <div className="my-5 flex gap-3">{(['pdf','csv'] as const).map(format=><button key={format} type="button" aria-pressed={statementFormat===format} onClick={()=>setStatementFormat(format)} className={'h-11 flex-1 rounded-full text-sm font-semibold '+(statementFormat===format?'bg-black text-white dark:bg-white dark:text-black':'bg-gray-100 dark:bg-[#222]')}>{format.toUpperCase()}</button>)}</div>
      <p className="text-xs text-gray-500 dark:text-gray-400">{collectionId?'Payments for this collection only.':incomingPos?'XPay payments only.':stockTradesOnly?'Stock trades only.':rail==='xstocks'?'XStocks activity only.':'Available records for the dates you choose.'}</p>
      {!!statementPeriod.from&&!!statementPeriod.to&&statementPeriod.from>statementPeriod.to&&<p role="alert" className="mt-3 text-xs text-red-500">End date must be on or after start date.</p>}
      {exportError&&<p role="alert" className="mt-4 text-center text-xs text-red-500">{exportError}</p>}
      <button type="button" disabled={!transactions.length||busy||exporting||!!statementPeriod.from&&!!statementPeriod.to&&statementPeriod.from>statementPeriod.to} onClick={()=>void exportStatement()} className="pocket-cta-primary mt-6 w-full">{exporting?'Preparing statement...':'Download '+statementFormat.toUpperCase()}</button>
    </PocketBottomSheet>}
    {busy&&!transactions.length?<PocketRecentActivitySkeleton/>:!visible.length?<p className="py-12 text-center text-xs text-gray-500 dark:text-gray-400">{error&&!transactions.length?error:stockTradesOnly?'No stock trades to show.':'No transactions to show.'}</p>:<div aria-label="Transactions">
      <PocketActivityList rows={visible} onSelect={setSelected} title={collectionId ? row=>row.payer : undefined}/>
    </div>}
    {selectedRow&&<PocketActivityReceipt row={selectedRow} onClose={closeReceipt} onRefund={onRefund}>{selectedRow.bridge&&<PocketBridgeActivityDetails bridge={selectedRow.bridge} checking={bridgeChecking?.(selectedRow.bridge.id)||false} message={bridgeMessages?.[selectedRow.bridge.id]||''} onCheck={()=>{if(selectedRow.bridge)void onBridgeCheck?.(selectedRow.bridge)}} onNewBridge={selectedRow.paymentFunding?.length ? undefined : onNewBridge}/>}</PocketActivityReceipt>}
  </div>
}
