import type {MarketplaceStore} from './marketplace/repository.js'
import {listDeveloperPayments} from './developer-payments.js'

type Row={recordId:string;product:string;status:string;amount:string;asset:string;checkoutUsd?:string|null}
type Page={payments:Row[];nextCursor:string|null}
type Reader=(input:{projectId:string;limit:number;cursor?:string})=>Promise<Page>

export async function paymentTotals(projectId:string,read:Reader=listDeveloperPayments,store?:MarketplaceStore){
  const totals=new Map<string,bigint>()
  const seen=new Set<string>()
  const books=(store?.books??[]).filter(b=>b.plan.projectId===projectId)
  const byCheckout=new Map(books.filter(b=>b.collectionCheckout).map(b=>[b.collectionCheckout!.checkoutId,b]))
  const counted=new Set<string>()
  const refunded=new Set<string>()
  let cursor:string|undefined
  let incomplete=false
  let usd=0n
  let valued=false
  function addUsd(asset:string,units:bigint,checkoutUsd?:string|null){
    if(checkoutUsd!==undefined){
      const price=/^(\d{1,40})(?:\.(\d{1,18}))?$/.exec(checkoutUsd??'')
      if(!price){incomplete=true;return}
      usd+=BigInt(price[1]+(price[2]??'').padEnd(18,'0'))
    }else if(['USDC','USDT','USD'].includes(asset.toUpperCase()))usd+=units
    else{incomplete=true;return}
    valued=true
  }
  do {
    const page=await read({projectId,limit:100,cursor})
    const previous=seen.size
    for(const row of page.payments){
      const key=row.product+':'+row.recordId
      if(seen.has(key))continue
      seen.add(key)
      const book=row.product==='checkout'?byCheckout.get(row.recordId):undefined
      if(book){
        counted.add(book.plan.paymentId)
        if(row.status==='refunded')refunded.add(book.plan.paymentId)
        if(book.fundingEvidence||row.status==='refunded')continue
      }
      if(row.status==='unknown')incomplete=true
      if(row.status!=='paid')continue
      const amount=/^(\d{1,40})(?:\.(\d{1,18}))?$/.exec(String(row.amount))
      if(!amount||!row.asset){incomplete=true;continue}
      const units=BigInt(amount[1]+(amount[2]??'').padEnd(18,'0'))
      addUsd(row.asset,units,row.checkoutUsd)
      totals.set(row.asset,(totals.get(row.asset)??0n)+units)
    }
    if(page.nextCursor && (page.nextCursor===cursor||seen.size===previous))throw Error('Payment history did not advance.')
    cursor=page.nextCursor??undefined
  }while(cursor)
  for(const book of books){
    if(!counted.has(book.plan.paymentId))seen.add('marketplace:'+book.plan.paymentId)
    if(!book.fundingEvidence||refunded.has(book.plan.paymentId))continue
    if(book.collectionStatus!=='finalized'||book.collectionProof?.evidenceId!==book.fundingEvidence){incomplete=true;continue}
    const returned=book.operations.filter(op=>op.kind==='refund'&&op.status==='settled').reduce((sum,op)=>sum+BigInt(op.units),0n)
    const net=BigInt(book.plan.amountUnits)-returned
    if(net<0n){incomplete=true;continue}
    if(net>0n)addUsd(book.plan.asset,net*1000000000000n)
    if(net>0n)totals.set(book.plan.asset,(totals.get(book.plan.asset)??0n)+net*1000000000000n)
  }
  const cents=(usd+5000000000000000n)/10000000000000000n
  const paidUsd=(!valued&&incomplete)?null:String(cents/100n)+'.'+String(cents%100n).padStart(2,'0')
  return {orders:seen.size,incomplete,paidUsd,volume:Array.from(totals,([asset,units])=>{
    const value=String(units).padStart(19,'0')
    return {asset,amount:(value.slice(0,-18)+'.'+value.slice(-18)).replace(/\.?0+$/,'')}
  })}
}

// Share concurrent reads only. Finished requests must see fresh payment status.
const pending=new Map<string,ReturnType<typeof paymentTotals>>()
export function readPaymentTotals(projectId:string,marketplace?:()=>Promise<MarketplaceStore|undefined>,archive?:{throughSequence:string;paymentIds:string[]}){
  const key=JSON.stringify([projectId,archive])
  const active=pending.get(key)
  if(active)return active
  const result=Promise.resolve(marketplace?.()).then(store=>paymentTotals(projectId,
    input=>listDeveloperPayments({...input,throughSequence:archive?.throughSequence}),
    store&&archive?{...store,books:store.books.filter(b=>!archive.paymentIds.includes(b.plan.paymentId))}:store)).finally(()=>pending.delete(key))
  pending.set(key,result)
  return result
}
