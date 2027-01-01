/** In-memory polling budget. Never changes transaction state or authorizes a retry. */
export class PocketRecoverySchedule {
 reset(key:string){this.entries.delete(key)}
 private entries=new Map<string,{at:number;delay:number;signature:string;retryAfter?:number}>()
 /** Resume status reads promptly without bypassing an explicit server throttle. */
 resume(now=Date.now()){for(const entry of this.entries.values())entry.at=Math.max(now,entry.retryAfter||0)}
 ready(key:string,now=Date.now(),signature?:string){const old=this.entries.get(key);if(old?.retryAfter&&now<old.retryAfter)return false;return !old||(signature!==undefined&&!!old.signature&&old.signature!==signature)||now>=old.at}
 success(key:string,signature:string,awaitingApproval=false,now=Date.now(),recentOperation=false,submittedOperation=false){
  const old=this.entries.get(key)
  const delay=awaitingApproval?60_000:recentOperation?4_000:old?.signature===signature?Math.min(submittedOperation?8_000:30_000,old.delay*2):4_000
  this.entries.set(key,{at:now+delay,delay,signature})
 }
 failure(key:string,retryAfterSeconds=0,now=Date.now()){
  const old=this.entries.get(key)
  const delay=Math.max(Math.min(60_000,Math.max(10_000,(old?.delay||0)*2)),retryAfterSeconds*1000)
  this.entries.set(key,{at:now+delay,delay,signature:old?.signature||'',retryAfter:retryAfterSeconds>0?now+retryAfterSeconds*1000:old?.retryAfter})
 }
}
