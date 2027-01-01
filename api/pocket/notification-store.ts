import type {PocketNoticeCategory} from '../../src/pocket/lib/pocketInboxPolicy.js'
import {createHash} from 'node:crypto'
import {readDurableJson,mutateDurableJson} from '../render-durable-store.js'
export type PocketNotice={category?:PocketNoticeCategory;id:string;eventId:string;title:string;body:string;path:string;createdAt:number;updatedAt:number;readAt?:number;occurredAt:number}
type Store={items:PocketNotice[];sellerReads?:Record<string,number>}
const key=(owner:string)=>'pocket:notifications:v1:'+createHash('sha256').update(owner).digest('hex')
export function upsertPocketNotice(items:PocketNotice[],eventId:string,input:{category?:PocketNoticeCategory;title:string;body:string;path:string;tag?:string;occurredAt?:number},now=Date.now()) {
 const id=input.tag||eventId,previous=items.find(n=>n.id===id),occurredAt=input.occurredAt??now
 if(previous&&(previous.eventId===eventId||previous.occurredAt>occurredAt||previous.eventId.endsWith(':refunded')&&!eventId.endsWith(':refunded')))return items
 const item:PocketNotice={id,eventId,...(input.category?{category:input.category}:{}),title:input.title,body:input.body,path:input.path,createdAt:previous?.createdAt||occurredAt,updatedAt:occurredAt,occurredAt}
 return [item,...items.filter(n=>n.id!==id)].sort((a,b)=>b.updatedAt-a.updatedAt).slice(0,200)
}
export async function savePocketNotice(owner:string,eventId:string,input:{category?:PocketNoticeCategory;title:string;body:string;path:string;tag?:string;occurredAt?:number}){
 await mutateDurableJson<Store>(key(owner),current=>({...current,items:upsertPocketNotice(current?.items||[],eventId,input)}))
}
export async function readPocketNotices(owner:string){return (await readDurableJson<Store>(key(owner)))?.items||[]}
export async function readInboxState(owner:string){
 return await readDurableJson<Store>(key(owner))??{items:[]}
}
export async function markPocketNoticesRead(owner:string,ids:string[]){
 await mutateDurableJson<Store>(key(owner),current=>{
  const now=Date.now(),sellerReads={...current?.sellerReads}
  for(const id of ids)if(/^seller:psub_[a-f0-9-]{36}$/.test(id))sellerReads[id]=now
  return {items:(current?.items||[]).map(n=>ids.includes(n.eventId)?{...n,readAt:now}:n),
   sellerReads:Object.fromEntries(Object.entries(sellerReads).filter(([,t])=>t>now-7*86400000).sort((a,b)=>b[1]-a[1]).slice(0,400))}
 })
}
