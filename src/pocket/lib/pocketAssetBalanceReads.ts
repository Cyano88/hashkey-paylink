type Entry={value?:unknown;at:number;retryAt:number;pending?:Promise<unknown>;fresh?:boolean}
const entries=new Map<string,Entry>()
const TTL=30_000
export function cachedPocketAssetRows<T>(key:string):T[]|undefined{
 const e=entries.get(key)
 return e?.value&&Date.now()-e.at<TTL&&e.retryAt===0?e.value as T[]:undefined
}
/** Memory-only, wallet-revision scoped, validated rows. No tokens or signing state. */
export async function readPocketAssetRows<T>(key:string,load:()=>Promise<T[]>,force=false):Promise<T[]>{
 let e=entries.get(key)
 if(e?.pending){
  if(force&&!e.fresh){await e.pending.catch(()=>{});return readPocketAssetRows(key,load,true)}
  return e.pending as Promise<T[]>
 }
 const cached=cachedPocketAssetRows<T>(key)
 if(!force&&cached)return cached
 if(!force&&e&&Date.now()<e.retryAt)throw Error('Balance refresh is temporarily unavailable')
 if(!e){e={at:0,retryAt:0};entries.set(key,e)}
 const entry=e
 const pending=load().then(rows=>{entry.value=rows;entry.at=Date.now();entry.retryAt=0;return rows},reason=>{entry.retryAt=Date.now()+5000;throw reason}).finally(()=>{delete entry.pending;for(const [k,v]of entries){if(entries.size<=32)break;if(k!==key&&!v.pending)entries.delete(k)}})
 entry.pending=pending;entry.fresh=force
 return pending
}
