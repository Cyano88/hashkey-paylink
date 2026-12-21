import {formatUnits} from 'viem'
import {toEventSelector,zeroAddress} from 'viem'
import tokens from '../../src/pocket/lib/pocketBaseStocks.json' with {type:'json'}
import {mutateDurableJson,readDurableJson} from '../render-durable-store.js'
const names=new Map(tokens.map(t=>[t.address.toLowerCase(),t.name.replace(/,?\s+(Corporation|Inc\.?|Ltd\.?|Incorporated)$/i,'')]))
const transfer=toEventSelector('Transfer(address,address,uint256)')
type Log={address:string;topics:string[];data:string;removed?:boolean;transactionHash:string;blockHash:string}
type Item={address:string;asset:string;hash:string;at:number;sent?:boolean;retryAt?:number;attempt?:number}
const key='pocket:base-stock-received:v1'
type Queue=Record<string,Item>
// Only canonical, successful Base receipts from the verified wallet event worker.
export function incomingStocks(address:string,hash:string,blockHash:string,logs:Log[]){
 const wallet=address.toLowerCase()
 const assets=new Set<string>()
 for(const log of logs){
  if(log.removed||log.transactionHash?.toLowerCase()!==hash.toLowerCase()||log.blockHash?.toLowerCase()!==blockHash.toLowerCase()||
     log.topics?.length!==3||log.topics[0]!==transfer||!/^0x[0-9a-f]{64}$/i.test(log.data)||!BigInt(log.data))continue
  const [from,to]=log.topics.slice(1).map(v=>/^0x0{24}[0-9a-f]{40}$/i.test(v)?'0x'+v.slice(-40).toLowerCase():'')
  // A purchase or swap debits the same wallet. Its trade notification owns that event.
  if(from===wallet)return []
  const asset=log.address.toLowerCase()
  if(to===wallet&&from&&from!==zeroAddress&&names.has(asset))assets.add(asset)
 }
 return [...assets]
}
export function stockNotice(item:Item){
 const name=names.get(item.asset)
 if(!name)return
 if(item.sent){
  const eventId='stock-sent:'+item.hash+':'+item.asset
  return {eventId,title:'Shares sent',body:'You sent '+name+' shares.',path:'/xstocks/portfolio',tag:eventId,occurredAt:item.at}
 }
 const eventId='stock-received:'+item.hash+':'+item.asset
 return {eventId,title:'Stock received',body:'You received '+name+' shares.',path:'/xstocks/portfolio',tag:eventId,occurredAt:item.at}
}
export async function queueStockReceipt(address:string,asset:string,hash:string,at:number,sent=false){
 const item={sent,address:address.toLowerCase(),asset:asset.toLowerCase(),hash:hash.toLowerCase(),at}
 const notice=stockNotice(item)
 if(!notice||!/^0x[0-9a-f]{64}$/.test(item.hash)||!/^0x[0-9a-f]{40}$/.test(item.address))return
 const id=notice.eventId+':'+item.address
 await mutateDurableJson<Queue>(key,old=>({...old,[id]:old?.[id]??item}))
}
// Called under the existing wallet event worker lock. No chain reads or device tokens stored.
export async function drainStockReceipts(){
 const queue=await readDurableJson<Queue>(key)
 if(!queue||!Object.keys(queue).length)return
 const {findPaymentOwnerByAddress}=await import('../privy-circle-link.js')
 const {sendPocketPush}=await import('./push-devices.js')
 const done:string[]=[],retry:string[]=[]
 for(const [id,item] of Object.entries(queue).filter(([,v])=>!v.retryAt||v.retryAt<=Date.now()).slice(0,20)){
  try{
   if(Date.now()-item.at>86400000){done.push(id);continue}
   const owner=await findPaymentOwnerByAddress('base',item.address)
   const notice=stockNotice(item)
   if(!owner||!notice||await sendPocketPush(owner,notice.eventId,notice))done.push(id)
  }catch{/* transient provider failure */}
  if(!done.includes(id))retry.push(id)
 }
 if(done.length||retry.length)await mutateDurableJson<Queue>(key,old=>{
  const next={...old}
  for(const id of done)delete next[id]
  for(const id of retry){
   const row=next[id]
   if(!row)continue
   const attempt=(row.attempt??0)+1
   next[id]={...row,attempt,retryAt:Date.now()+Math.min(3600000,30000*2**Math.min(attempt,7))}
  }
  return next
 })
}

// A completed transfer can include a USDC reimbursement in the same Base transaction.
type TransferRecord={stage:string;owner:string;hash?:string;fee:string}
export function stockFeeHashes(owner:string,journal?:TransferRecord&{previous?:TransferRecord[]}){
 return new Set((journal?[journal,...(journal.previous??[])]:[])
  .filter(r=>r.owner===owner&&r.stage==='sent'&&Number(r.fee)>0&&/^0x[0-9a-f]{64}$/i.test(r.hash??''))
  .map(r=>r.hash!.toLowerCase()))
}
export async function readStockFeeHashes(owner:string){
 return stockFeeHashes(owner,await readDurableJson<TransferRecord&{previous?:TransferRecord[]}>('stocks:withdrawal:base:v1:'+owner))
}

type Credit={txHash:string;at:number;symbol:string;quantity:string;shares:string|null;sender:string;address:string;direction:'in';fee:null}
const creditKey=(wallet:string)=>'stocks:base:credits:v1:'+wallet.toLowerCase()
export function stockCredit(address:string,asset:string,hash:string,at:number,from:string,units:bigint,ratio:bigint){
 const token=tokens.find(t=>t.address.toLowerCase()===asset.toLowerCase())
 if(!token||!/^0x[a-f0-9]{64}$/i.test(hash)||![address,from].every(a=>/^0x[a-f0-9]{40}$/i.test(a)&&a.toLowerCase()!==zeroAddress)||
    address.toLowerCase()===from.toLowerCase()||units<=0n||!Number.isSafeInteger(at)||at<=0)return
 const shares=units*ratio/10n**18n
 return {txHash:hash.toLowerCase(),at,symbol:token.symbol,quantity:formatUnits(units,8),shares:shares>0n?formatUnits(shares,8):null,
   sender:from.toLowerCase(),address:address.toLowerCase(),direction:'in',fee:null} satisfies Credit
}
export async function recordStockCredit(item?:Credit){
 if(!item)return
 await mutateDurableJson<Credit[]>(creditKey(item.address),old=>{
  const same=(r:Credit)=>r.txHash===item.txHash&&r.symbol===item.symbol&&r.sender===item.sender
  if(old?.some(r=>same(r)&&r.shares!==null))return old
  return [item,...(old??[]).filter(r=>!same(r))].sort((a,b)=>b.at-a.at).slice(0,500)
 })
}
export async function readStockCredits(wallet:string){
 return (await readDurableJson<Credit[]>(creditKey(wallet))??[]).filter(r=>r.address===wallet.toLowerCase())
}
// Called only after incomingStocks confirms this is a deposit, not a trade.
export function stockCreditUnits(wallet:string,asset:string,hash:string,blockHash:string,logs:Log[]){
 const totals=new Map<string,bigint>()
 for(const log of logs){
  if(log.removed||log.transactionHash?.toLowerCase()!==hash.toLowerCase()||log.blockHash?.toLowerCase()!==blockHash.toLowerCase()||
    log.address.toLowerCase()!==asset||log.topics?.length!==3||log.topics[0]!==transfer||!/^0x[0-9a-f]{64}$/i.test(log.data))continue
  const [from,to]=log.topics.slice(1).map(v=>/^0x0{24}[0-9a-f]{40}$/i.test(v)?'0x'+v.slice(-40).toLowerCase():'')
  if(from&&from!==zeroAddress&&from!==wallet.toLowerCase()&&to===wallet.toLowerCase()&&BigInt(log.data)>0n)
    totals.set(from,(totals.get(from)??0n)+BigInt(log.data))
 }
 return totals
}
