import {useEffect,useState} from 'react'
import {createPublicClient,formatUnits,getAddress,http,parseAbi} from 'viem'
import {celo} from 'viem/chains'
import {crossBridgeAssets} from '../lib/pocketCrossBridgeAssets'
import {registerPocketRefreshHandler} from '../lib/pocketRefresh'
import usePocketFxQuote from './usePocketFxQuote'
import type {PocketAssetHolding} from '../components/PocketAssetsSheet'

const client=createPublicClient({chain:celo,transport:http(undefined,{retryCount:1,timeout:8000})})
const abi=parseAbi(['function balanceOf(address) view returns (uint256)'])
const tokens=crossBridgeAssets('celo')
type Snapshot={scope:string;values:Record<string,number>;nativePrice:number|null;error:boolean}

type Subscriber=(snapshot:Snapshot)=>void
type Entry={listeners:Set<Subscriber>;snapshot?:Snapshot;pending?:Promise<void>;lastAttempt:number}
const entries=new Map<string,Entry>()
function subscribePortfolio(scope:string,address:string,listener:Subscriber){
 let entry=entries.get(scope)
 if(!entry){entry={listeners:new Set(),lastAttempt:0};entries.set(scope,entry)}
 const shared=entry
 shared.listeners.add(listener)
 if(shared.snapshot)listener(shared.snapshot)
 const load=(force=false)=>{
  if(document.hidden||navigator.onLine===false)return
  if(shared.pending)return shared.pending
  if(Date.now()-shared.lastAttempt<(force?1500:30000))return
  shared.lastAttempt=Date.now()
  shared.pending=(async()=>{
    const account=getAddress(address),blockNumber=await client.getBlockNumber({cacheTime:0})
    const rows=await Promise.allSettled(tokens.map(async token=>{
     const units=token.native?await client.getBalance({address:account,blockNumber}):await client.readContract({address:getAddress(token.address),abi,functionName:'balanceOf',args:[account],blockNumber})
     return [token.symbol,Number(formatUnits(units,token.decimals))] as const
    }))
    const values=Object.fromEntries(rows.flatMap(r=>r.status==='fulfilled'?[r.value]:[]))
    let nativePrice:number|null=null
    if(values.CELO>0)try{
     const response=await fetch('https://coins.llama.fi/prices/current/coingecko:celo',{signal:AbortSignal.timeout(5000)})
     const price=(await response.json()).coins['coingecko:celo']
     if(response.ok&&price.symbol==='CELO'&&Number.isFinite(price.price)&&price.price>0&&Math.abs(Date.now()-price.timestamp*1000)<3600000)nativePrice=price.price
    }catch{/* The quantity remains visible without a current price. */}
    shared.snapshot={scope,values:{...shared.snapshot?.values,...values},nativePrice,error:rows.some(r=>r.status==='rejected')}
  })().catch(()=>{
   shared.snapshot={scope,values:shared.snapshot?.values??{},nativePrice:shared.snapshot?.nativePrice??null,error:true}
  }).finally(()=>{
   shared.pending=undefined
   if(shared.snapshot)for(const notify of shared.listeners)notify(shared.snapshot)
   if(!shared.listeners.size)entries.delete(scope)
  })
  return shared.pending
 }
 const tick=()=>{void load()}
 tick()
 const timer=window.setInterval(tick,30000),off=registerPocketRefreshHandler(()=>load(true))
 window.addEventListener('online',tick);document.addEventListener('visibilitychange',tick)
 return ()=>{
  shared.listeners.delete(listener);clearInterval(timer);off()
  window.removeEventListener('online',tick);document.removeEventListener('visibilitychange',tick)
  if(!shared.listeners.size&&!shared.pending)entries.delete(scope)
 }
}

export default function usePocketCeloPortfolio(owner:string,address:string){
 const scope=JSON.stringify([owner,address.toLowerCase()])
 const [snapshot,setSnapshot]=useState<Snapshot>()
 useEffect(()=>{
  if(owner&&address)return subscribePortfolio(scope,address,setSnapshot)
 },[scope,address,owner])
 const current=snapshot?.scope===scope?snapshot:undefined
 const fx=usePocketFxQuote(1,(current?.values.cNGN??0)>0,'NGN',true)
 const holdings:PocketAssetHolding[]=tokens.map(({symbol})=>{
  const quantity=current?.values[symbol]
  const rate=symbol==='CELO'?current?.nativePrice:symbol==='cNGN'?(fx.quote?.rate&&fx.quote.rate>0?1/fx.quote.rate:null):1
  return {id:'celo:'+symbol,symbol,network:'Celo',networkIcon:'/brand/celo-logo.svg',icon:symbol==='USDT'?'/brand/usdt.svg':symbol==='USDC'?'/brand/usdc-circle-logo.png':'/brand/celo-logo.svg',quantity:quantity??0,known:quantity!==undefined,valueUsd:quantity===0?0:quantity!==undefined&&rate!=null?quantity*rate:null,valueLoading:symbol==='cNGN'&&fx.loading,stale:current?.error}
 })
 return {holdings,complete:!owner||!address||(!current?.error&&holdings.every(r=>r.known&&r.valueUsd!==null)),unavailable:!!current?.error||holdings.some(r=>r.known&&r.valueUsd===null&&!r.valueLoading),total:holdings.reduce((sum,r)=>sum+(r.valueUsd??0),0)}
}
