import assert from 'node:assert/strict'
import test from 'node:test'
import {createSharedAssetPricing} from '../api/pocket/shared-asset-pricing.ts'
import {createSpotBatch} from '../api/pocket/market-tape.ts'
import {createNativeBalanceReader} from '../api/pocket/native-balances.ts'
import {readPocketEurcBalances} from '../api/pocket/eurc-balances.ts'
for(const name of ['OKX_DEX_API_KEY','OKX_DEX_SECRET_KEY','OKX_DEX_PASSPHRASE','COINGECKO_PRO_API_KEY'])process.env[name]='fixture'
test('stalled primary body falls back once and cannot overwrite a later quote',async()=>{
 let time=1800000000000,reads=0,backups=0,late!:(v:unknown)=>void
 const fetcher:typeof fetch=async(url,init)=>{
  if(String(url).includes('coingecko')){
   backups++
   return Response.json({solana:{usd:40,last_updated_at:time/1000},'euro-coin':{usd:1.1,last_updated_at:time/1000}})
  }
  const data=JSON.parse(String(init?.body)).map((row:any)=>({...row,price:'50',time}))
  if(++reads===1)return {ok:true,json:()=>new Promise(resolve=>{late=resolve})} as Response
  return Response.json({code:0,data})
 }
 const read=createSharedAssetPricing(fetcher,()=>time)
 const result=await Promise.all([read('SOL'),read('EURC'),read('SOL')])
 assert.deepEqual(result.map(r=>r.usd),[40,1.1,40])
 assert.deepEqual([reads,backups],[1,1])
 time+=21000
 assert.equal((await read('SOL')).usd,50)
 late({code:0,data:[{chainIndex:'501',tokenContractAddress:'11111111111111111111111111111111',price:'999',time:time+1}]})
 await new Promise(resolve=>setImmediate(resolve))
 assert.equal((await read('SOL')).usd,50)
})
test('stalled backup releases its shared batch and retries after the cooldown',async()=>{
 let time=1800000000000
 const batch=createSpotBatch(()=>time)
 assert.deepEqual(await batch(()=>new Promise(()=>{})),[])
 time+=21000
 const rows=await batch(async()=>Response.json({solana:{usd:40,last_updated_at:time/1000}}))
 assert.equal(rows[0].price,40)
})
function fixture(mode:string){
 let t=1800000000000,okx=0,cg=0
 const now=()=>t
 const request:typeof fetch=async(url,options)=>{
  const host=new URL(String(url)).hostname
  if(host==='web3.okx.com'){
   okx++
   if(mode==='offline'||mode==='both')throw Error('offline')
   const data=JSON.parse(String(options?.body)).map((row:any)=>({...row,price:'2',time:t}))
   if(mode==='partial')data.splice(data.findIndex((r:any)=>r.chainIndex==='501'),1)
   if(mode==='duplicate')data.push(data.find((r:any)=>r.chainIndex==='501'))
   if(mode==='expired')for(const row of data)row.time=t-60001
   return Response.json({code:'0',data})
  }
  assert.equal(host,'pro-api.coingecko.com')
  cg++
  if(mode==='both')return new Response(null,{status:429})
  const q=(usd:number)=>({usd,last_updated_at:t/1000})
  return Response.json({solana:q(59),ethereum:q(1500),'euro-coin':q(1.07)})
 }
 const read=createSharedAssetPricing(request,now)
 return {read,now,request,calls:()=>[okx,cg],advance:(ms:number)=>t+=ms}
}
test('single OKX batch, no backup on success, refresh when due',async()=>{
 const f=fixture('ok')
 await Promise.all(['SOL','ETH','EURC','SOL'].map(s=>f.read(s)))
 assert.deepEqual(f.calls(),[1,0])
 await assert.rejects(f.read('UNKNOWN'))
 f.advance(21000);await f.read('SOL')
 assert.deepEqual(f.calls(),[2,0])
})
for(const mode of ['duplicate','partial','expired','offline'])test(mode+' validates each price and coalesces independent backup',async()=>{
 const f=fixture(mode)
 const [sol,eth,eurc]=await Promise.all(['SOL','ETH','EURC'].map(s=>f.read(s)))
 assert.equal(sol.usd,59)
 assert.equal(eth.usd,['duplicate','partial'].includes(mode)?2:1500)
 assert.equal(eurc.usd,['duplicate','partial'].includes(mode)?2:1.07)
 assert.deepEqual(f.calls(),[1,1])
})
test('stale, future, zero, malformed and wrong-token backups are unavailable',async()=>{
 const now=()=>1800000000000
 for(const row of [{usd:59,last_updated_at:1799999940},{usd:59,last_updated_at:1800000010},{usd:0,last_updated_at:1800000000},{usd:'59',last_updated_at:1800000000},null]){
  const batch=createSpotBatch(now)
  const read=createSharedAssetPricing(async()=>new Response(null,{status:429}),now,()=>batch(async()=>Response.json({solana:row,ethereum:{usd:1,last_updated_at:1800000000}})))
  await assert.rejects(read('SOL'))
 }
})
test('outage preserves quantities without new wallet requests',async()=>{
 const f=fixture('both')
 let calls=0
 const reader=createNativeBalanceReader(async()=>{calls++;return 0.004745199},f.request,f.now)
 const link=async(key:string)=>key.includes('solana')?{privyUserId:'user',chain:'solana',circleWalletAddress:'wallet',circleWalletId:'id',updatedAt:1}:null
 for(let i=0;i<2;i++){
  const row=(await reader('user',link as any))[4]
  assert.equal(row.quantity,0.004745199);assert.equal(row.valueUsd,null)
 }
 assert.equal(calls,1)
 assert.deepEqual(f.calls(),[1,1])
})
test('EURC on both networks shares one price, zero balances need none',async()=>{
 const f=fixture('offline')
 const link=async(key:string)=>{const base=key.includes('base');return {privyUserId:'user',chain:base?'base':'arc',circleBlockchain:base?'BASE':'ARC',circleWalletAddress:'address'}}
 for(const qty of [0,10]){
  const rows=await readPocketEurcBalances('user',link as any,async()=>qty,async()=>(await f.read('EURC')).usd)
  assert.deepEqual(rows.map(r=>r.valueUsd),[qty*1.07,qty*1.07])
  assert.deepEqual(f.calls(),qty?[1,1]:[0,0])
 }
})
