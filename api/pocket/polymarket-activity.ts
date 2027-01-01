import {tradeKey,tradeRow,tradeNotice,rowTrade,type MarketTrade} from './polymarket-trade-receipt.js'
import {readDurableJson} from '../render-durable-store.js'
import type {PocketActivityRow} from '../../src/pocket/lib/pocketSchemas.js'

type Job={polygon?:boolean;polygonWallet?:string;debited?:string;observed?:{at:number;txHash:string;creditedUnits:string};state:string;amount:string;credited?:string;source?:string;destination?:string;wallet?:string;base?:string;market:string;target?:string;sourceTime?:number;expires:number;creditedAt?:number}
type Journal={current?:Job;history?:Job[]}
const valid=(s?:string):s is string=>!!s&&/^0x[\da-f]{64}$/i.test(s)&&!/^0x0+$/i.test(s)
const address=(s?:string):s is string=>!!s&&/^0x[\da-f]{40}$/i.test(s)
const units=(s?:string):s is string=>!!s&&/^[1-9]\d{0,17}$/.test(s)
function decimal(value:string){
 const s=value.padStart(7,'0')
 return (s.slice(0,-6)+'.'+s.slice(-6)).replace(/\.?0+$/,'')
}
export function marketEvents(funding?:Journal,withdrawal?:Journal){
 const rows:PocketActivityRow[]=[]
 const hashes=new Set<string>()
 for(const [direction,store] of [['fund',funding],['withdraw',withdrawal]] as const){
  const fund=direction==='fund'
  for(const job of [store?.current,...(store?.history??[])]){
   if(!job)continue
   // A sent intent alone is never a receipt. Only a recent verified Base
   // observation can be displayed while waiting for the safe head.
   const seen=!fund&&job===store?.current&&job.state==='sent'?job.observed:undefined
   if(seen&&(!Number.isSafeInteger(seen.at)||seen.at>Date.now()||Date.now()-seen.at>=600000))continue
   if(!seen&&job.state!=='credited')continue
   const j=seen?{...job,destination:seen.txHash,credited:seen.creditedUnits,creditedAt:seen.at}:job
   if(!valid(j.source)||!valid(j.destination)||!units(j.amount)||!units(j.credited))continue
   const wallet=fund?j.wallet:j.polygon?j.polygonWallet:j.base
   if(!address(wallet)||!address(j.market))continue
   const hash=(fund?j.source:j.destination).toLowerCase()
   const ts=j.creditedAt??j.sourceTime??(j.expires-30000)
   if(!Number.isSafeInteger(ts)||ts<1||hashes.has(hash))continue
   hashes.add(hash)
   const eventId='polymarket:'+direction+':'+hash
   const label=fund?'Polymarket funded':'Polymarket withdrawal'
   rows.push({eventId,ts,chain:j.polygon?'polygon':'base',txHash:hash,assetSymbol:'USDC',amount:decimal(fund?(j.debited??j.amount):j.credited),
    source:fund?'wallet-withdrawal':'wallet-deposit',direction:fund?'out':'in',paycrestStatus:seen?'processing':'confirmed',settlementType:'wallet_transfer',
    payer:fund?wallet:j.market,recipient:fund?j.market:wallet,activityLabel:label,memo:label,
    marketTransfer:{...(j.polygon?{polygon:true}:{}),...(seen&&{confirming:true}),direction,amountUnits:j.debited??j.amount,creditedUnits:j.credited,sourceHash:j.source,txHash:j.destination,at:ts}
   } as PocketActivityRow)
  }
 }
 const pending=[funding?.current,withdrawal?.current].filter((j):j is Job=>!!j&&['approval','issuing','submitting','submitted','sent'].includes(j.state))
 return {rows,hashes,pending}
}
export async function readMarketEvents(owner:string){
 const [fund,withdraw,trades]=await Promise.all([readDurableJson<Journal>('pocket:polymarket:funding:'+owner),readDurableJson<Journal>('pocket:polymarket:withdraw:v1:'+owner),readDurableJson<MarketTrade[]>(tradeKey(owner))])
 const result=marketEvents(fund,withdraw)
 result.rows.push(...(trades??[]).map(tradeRow))
 return result
}
type Events=ReturnType<typeof marketEvents>
function walletRow(row:PocketActivityRow){
 return (row.chain==='base'||row.chain==='polygon')&&(!row.assetSymbol||row.assetSymbol==='USDC')&&['wallet-withdrawal','wallet-deposit','wallet-transfer'].includes(row.source??'')
}
export function mergeMarketEvents(rows:PocketActivityRow[],events:Events){
 // Main Activity shows wallet movements only. Trades belong in Predict.
 const transfers=events.rows.filter(row=>!rowTrade(row))
 rows=rows.filter(row=>!rowTrade(row))
 if(!transfers.length)return rows
 const ids=new Set(transfers.map(row=>row.eventId))
 return [...transfers,...rows.filter(row=>!ids.has(row.eventId)&&(!walletRow(row)||!events.hashes.has(row.txHash?.toLowerCase())))].sort((a,b)=>b.ts-a.ts)
}
export function marketNotice(row:PocketActivityRow){
 const trade=rowTrade(row)
 if(trade)return tradeNotice(trade)
 const transfer=(row as PocketActivityRow&{marketTransfer?:{creditedUnits:string;direction:string}}).marketTransfer
 if(!transfer||!units(transfer.creditedUnits))return
 const fund=transfer.direction==='fund'
 const cents=(BigInt(transfer.creditedUnits)+5000n)/10000n
 const amount=BigInt(transfer.creditedUnits)<10000n?'<0.01':String(cents/100n)+'.'+String(cents%100n).padStart(2,'0')
 return {occurredAt:row.ts,title:fund?'Polymarket funded':'Withdrawal received',body:fund?amount+' pUSD added to your Polymarket balance.':amount+' USDC received on '+(row.chain==='polygon'?'Polygon':'Base')+'.',
  path:'/activity?receipt='+encodeURIComponent(row.eventId),tag:'pocket-'+row.eventId}
}
// Called after a matched observation or final credit is persisted. The worker uses the
// identical event ID and durable delivery claim if this attempt fails.
export async function notifyMarketCredit(owner:string,direction:'fund'|'withdraw',job:Job,send?:typeof import('./push-devices.js').sendPocketPush){
 const single={current:job}
 const [row]=(direction==='fund'?marketEvents(single):marketEvents(undefined,single)).rows
 if(!row||row.ts>Date.now()||Date.now()-row.ts>=600000)return false
 const notice=marketNotice(row)
 if(!notice)return false
 const deliver=send??(await import('./push-devices.js')).sendPocketPush
 return deliver(owner,row.eventId,notice)
}
// Defer ambiguous inbound wallet pushes briefly. Never label a payment from the amount alone.
export function deferMarketPush(row:PocketActivityRow,events:Events,now:number){
 if(!walletRow(row))return false
 return events.pending.some(j=>{
  if(row.chain!==(j.polygon?'polygon':'base'))return false
  if(j.wallet&&row.direction==='out'){
   if(valid(j.source))return j.source.toLowerCase()===row.txHash.toLowerCase()
   return !!j.target&&row.recipient?.toLowerCase()===j.target.toLowerCase()&&row.ts>=j.expires-60000&&now-j.expires<600000
  }
  const wallet=j.polygon?j.polygonWallet:j.base
  return !!wallet&&row.direction==='in'&&row.recipient?.toLowerCase()===wallet.toLowerCase()&&row.ts>=j.expires-60000&&now-j.expires<600000
 })
}
