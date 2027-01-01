import {vaults,type Vault,check} from './base-earn-plan.js'
type Point={timestamp:number;share_price_ray:string}
type History={params:{chain_id:string;vault_address:string};data:Point[]}
type Listing={address:string;chain:number;currentApy:number;asOf:number}

export function eligible(v:Listing,key:Vault){
 const age=Date.now()-v.asOf
 return v.chain===8453&&v.address===vaults[key]&&Number.isFinite(v.currentApy)&&v.currentApy>=0&&age>=-60000&&age<3600000
}
export function rateFromHistory(h:History,key:Vault):Listing{
 const address=vaults[key]
 check(String(h.params.chain_id)==='8453'&&h.params.vault_address.toLowerCase()===address)
 const points=h.data.filter(p=>Number.isSafeInteger(p.timestamp)&&/^[1-9]\d{0,49}$/.test(p.share_price_ray)).sort((a,b)=>a.timestamp-b.timestamp)
 const end=points.at(-1)
 check(end)
 const week=7*86400,target=end.timestamp-week
 const start=[...points].reverse().find(p=>p.timestamp<=target)
 const next=points.find(p=>p.timestamp>=target)
 check(start&&next&&next.timestamp-start.timestamp<=86400)
 const fraction=next.timestamp===start.timestamp?0:(target-start.timestamp)/(next.timestamp-start.timestamp)
 const first=Number(start.share_price_ray)*(1-fraction)+Number(next.share_price_ray)*fraction
 const currentApy=Math.expm1(Math.log(Number(end.share_price_ray)/first)*365/7)
 return {chain:8453,address,currentApy,asOf:end.timestamp*1000}
}
let cache:{at:number;request:Promise<Listing[]>}|undefined
export function listings(){
 if(cache&&Date.now()-cache.at<60000)return cache.request
 const request=Promise.allSettled((Object.keys(vaults) as Vault[]).map(async key=>{
  const r=await fetch('https://api.morpho.org/v0/vaults-v1/8453:'+vaults[key]+'/state/history',{signal:AbortSignal.timeout(6000)})
  check(r.ok)
  return rateFromHistory(await r.json(),key)
 })).then(results=>results.flatMap(r=>r.status==='fulfilled'?[r.value]:[]))
 cache={at:Date.now(),request}
 return request
}
