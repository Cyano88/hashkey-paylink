import {randomUUID} from 'node:crypto'
import type {Address} from 'viem'
import {mutateDurableJson,readDurableJson} from '../render-durable-store.js'

type Job={attempt:string;state:'sending'|'submitted'|'rejected';id?:string}
type DB={read:(key:string)=>Promise<Job|undefined>;write:(key:string,fn:(old:Job|undefined)=>Job)=>Promise<Job>}
const db:DB={read:k=>readDurableJson<Job>(k),write:(k,fn)=>mutateDurableJson<Job>(k,fn)}
const relay='https://relayer-v2.polymarket.com'
async function prepare(address:Address){
 const key=process.env.POLYMARKET_BUILDER_API_KEY?.trim()
 const secret=process.env.POLYMARKET_BUILDER_SECRET?.trim()
 const passphrase=process.env.POLYMARKET_BUILDER_PASSPHRASE?.trim()
 if(!key||!secret||!passphrase)throw Error()
 const {BuilderConfig}=await import('@polymarket/builder-signing-sdk')
 const {buildDepositWalletCreateRequest}=await import('@polymarket/builder-relayer-client')
 const {getContractConfig}=await import('@polymarket/builder-relayer-client/dist/config/index.js')
 const config=new BuilderConfig({localBuilderCreds:{key,secret,passphrase}})
 const payload=buildDepositWalletCreateRequest(address,getContractConfig(137).DepositWalletContracts)
 if(payload.type!=='WALLET-CREATE'||payload.from!==address||payload.to!=='0x00000000000Fb5C9ADea0298D729A0CB3823Cc07')throw Error()
 const body=JSON.stringify(payload)
 const headers=await config.generateBuilderHeaders('POST','/submit',body)
 if(!headers?.POLY_BUILDER_SIGNATURE)throw Error()
 return ()=>fetch(relay+'/submit',{method:'POST',headers:{...headers,'Content-Type':'application/json'},
   body,signal:AbortSignal.timeout(7000),redirect:'error',cache:'no-store'})
}

// The only calldata allowed here is the SDK's wallet creation request.
// Readiness comes from the independently derived on-chain address, never a relay acknowledgement.
export async function activateDeposit(owner:Address,deposit:{address:Address;deployed:boolean},
 storage=db,build=prepare,request=fetch){
 if(deposit.deployed)return 'ready'
 const key='pocket:polymarket:deployment:v1:'+deposit.address.toLowerCase()
 const previous=await storage.read(key)
 if(previous&&previous.state!=='rejected'){
   if(!previous.id)return 'pending'
   const status=await request(relay+'/transaction?id='+encodeURIComponent(previous.id),{redirect:'error',cache:'no-store',signal:AbortSignal.timeout(4000)})
   if(!status.ok)return 'pending'
   const rows=await status.json()
   const row=Array.isArray(rows)&&rows.find(r=>r.transactionID===previous.id)
   if(!row||!['STATE_FAILED','STATE_INVALID'].includes(row.state))return 'pending'
   await storage.write(key,old=>old?.attempt===previous.attempt?{...previous,state:'rejected'}:old??previous)
   return 'rejected'
 }
 const submit=await build(owner)
 const attempt=randomUUID()
 const job=await storage.write(key,old=>old&&old.state!=='rejected'?old:{attempt,state:'sending'})
 if(job.attempt!==attempt)return 'pending'
 try{
   const result=await submit()
   if([400,401,403,404,422,429].includes(result.status)){
     await storage.write(key,()=>({attempt,state:'rejected'}))
     return 'rejected'
   }
   if(!result.ok)return 'pending'
   const id=(await result.json())?.transactionID
   if(typeof id==='string'&&/^[a-zA-Z0-9_-]{1,128}$/.test(id))
     await storage.write(key,()=>({attempt,state:'submitted',id}))
 }catch{/* A lost submission response cannot authorize a second deployment. */}
 return 'pending'
}
