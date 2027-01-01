type Gift = {released:boolean;unlockAt:number;asset:string;recipient:string;units:bigint}
type Event = {hash:string;name:string;address:string;units:bigint;recipient:string;id?:string;asset?:string;from?:string}
type Receipt = {hash:string;status:number}
export type ReleaseAdapter = {
  // These reads must use finalized Base state. Independent claims may have a different hash.
  readConfirmed(id:string):Promise<Gift>
  delivery(id:string,hash:string|null):Promise<(Receipt & {events:Event[]})|null>
  receipt(hash:string):Promise<Receipt|null>
  canRelease(id:string):Promise<boolean|'blocked'>
  // Local preparation only. Never broadcast until the lease owner has saved the hash.
  // The payer must restore the exact original operation by hash, never sign a replacement.
  restore?(id:string,hash:string):Promise<{hash:string;broadcast():Promise<unknown>}|null>
  prepare(id:string):Promise<{hash:string;broadcast():Promise<unknown>}>
}
export class FundingMismatch extends Error {}
type State='waiting'|'checking'|'released'|'review'|'blocked'
type Job={id:string;state:'waiting'|'checking';review_only?:boolean;recoverable?:boolean;attempt:number;checks:number;attemptHash:string|null}
type Save=(state:State,due:number|null,hash:string|null,checks:number,delivery:string|null,recoverable?:boolean)=>Promise<boolean>
const validHash=(s:unknown):s is string=>typeof s==='string'&&/^0x[0-9a-f]{64}$/.test(s)&&BigInt(s)!==0n
const same=(a?:string,b?:string)=>!!a&&/^0x[0-9a-f]{40}$/i.test(a)&&a.toLowerCase()===b?.toLowerCase()
export function verifiedDelivery(receipt:Receipt & {events:Event[]},escrow:string,id:string,gift:Gift){
  if(receipt.status!==1||!validHash(receipt.hash)||typeof gift.units!=='bigint'||gift.units<=0n)return false
  const matches=receipt.events.filter(e=>e.hash===receipt.hash&&e.units===gift.units&&same(e.recipient,gift.recipient))
  return matches.some(e=>e.name==='Released'&&same(e.address,escrow)&&e.id===id&&same(e.asset,gift.asset))&&
    matches.some(e=>e.name==='Transfer'&&same(e.address,gift.asset)&&same(e.from,escrow))
}
export async function processBaseRelease(job:Job,escrow:string,now:number,adapter:ReleaseAdapter,save:Save){
  const {id}=job
  let recovering=job.recoverable===true
  let checking=job.state==='checking',hash=job.attemptHash
  const retry=(n:number)=>now+Math.min(3600,30*2**Math.min(n-1,7))
  // Lease attempts count all runs. Checks count only inconclusive observations of this submission.
  const defer=async()=>{
    if(!checking)return job.attempt>=16?save('blocked',null,hash,0,null):save('waiting',retry(job.attempt),hash,0,null)
    const count=job.checks+1
    return count>=10&&(!adapter.restore||!validHash(hash)||job.review_only)?save('review',null,hash,count,null):save('checking',retry(count),hash,count>=1000?995:count,null,recovering)
  }
  async function reconcile(gift:Gift){
    if(gift.released===true){
      checking=true
      const r=await adapter.delivery(id,hash)
      if(r&&verifiedDelivery(r,escrow,id,gift))return save('released',null,hash,job.checks,r.hash)
    }else if(gift.released===false&&validHash(hash)){
      const r=await adapter.receipt(hash)
      // A restart may restore the saved operation until the payer lookup succeeds.
      // A missing payer record may be temporary. Never replace an uncertain transaction.
      if(!r&&job.state==='checking'&&!job.review_only&&(recovering||(job.checks>=5&&job.checks%5===0))&&adapter.restore&&gift.unlockAt<=now){
        const original=await adapter.restore(id,hash)
        if(!original)return defer()
        if(original.hash!==hash)return save('review',null,hash,job.checks,null)
        const eligible=await adapter.canRelease(id)
        if(eligible==='blocked')return save('review',null,hash,job.checks,null)
        if(eligible===true){
          if(!await save('checking',now+120,hash,job.checks,null,true))return
          await original.broadcast()
          recovering=false
        }
      }
      if(r?.hash===hash&&r.status===0&&!job.review_only)return job.attempt>=16?save('blocked',null,hash,0,null):save('waiting',retry(job.attempt),hash,0,null)
    }
    return defer()
  }
  try{
    const gift=await adapter.readConfirmed(id)
    if(gift.released===true||checking)return await reconcile(gift)
    if(gift.released!==false||!Number.isSafeInteger(gift.unlockAt)||gift.unlockAt<0||gift.units<=0n)return defer()
    if(gift.unlockAt>now)return save('waiting',gift.unlockAt,hash,0,null)
    const eligible=await adapter.canRelease(id)
    if(eligible==='blocked')return save('blocked',null,hash,0,null)
    if(eligible!==true)return defer()
    const tx=await adapter.prepare(id)
    if(!validHash(tx.hash)||typeof tx.broadcast!=='function')return defer()
    hash=tx.hash
    // A DB timeout here is ambiguous. Do not overwrite a possibly committed checking state.
    try{if(!await save('checking',now+120,hash,0,null,true))return}catch{return}
    checking=true
    recovering=true
    await tx.broadcast()
    recovering=false
    return await reconcile(await adapter.readConfirmed(id))
  }catch(error){
    if(error instanceof FundingMismatch)return save(checking?'review':'blocked',null,hash,job.checks,null)
    return defer()
  }
}
