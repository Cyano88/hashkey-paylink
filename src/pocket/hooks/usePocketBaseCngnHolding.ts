import {useEffect,useState} from 'react'
import usePocketFxQuote from './usePocketFxQuote'

export default function usePocketBaseCngnHolding(baseAddress?:string){
 const [baseCngn,setBaseCngn]=useState<{address:string;quantity:number|null}>()
 useEffect(()=>{
  if(!baseAddress)return
  let active=true
  const read=async()=>{
   const [{createPublicClient,http,parseAbi,getAddress,formatUnits},{base},{POCKET_CNGN}]=await Promise.all([import('viem'),import('viem/chains'),import('../lib/pocketCngn')])
   const client=createPublicClient({chain:base,transport:http(undefined,{timeout:8000,retryCount:0})})
   if(await client.getChainId()!==base.id)throw Error('Base network changed.')
   const value=await client.readContract({address:getAddress(POCKET_CNGN.base.address),abi:parseAbi(['function balanceOf(address) view returns (uint256)']),functionName:'balanceOf',args:[getAddress(baseAddress)]})
   if(active)setBaseCngn({address:baseAddress,quantity:Number(formatUnits(value,POCKET_CNGN.base.decimals))})
  }
  let reading=false,lastAttempt=0
  const refresh=()=>{
   if(reading||document.visibilityState==='hidden'||navigator.onLine===false||Date.now()-lastAttempt<30000)return
   reading=true;lastAttempt=Date.now()
   void read().catch(()=>{if(active)setBaseCngn(previous=>previous?.address===baseAddress?previous:{address:baseAddress,quantity:null})}).finally(()=>{reading=false})
  }
  refresh();window.addEventListener('focus',refresh);window.addEventListener('online',refresh);document.addEventListener('visibilitychange',refresh)
  return ()=>{active=false;window.removeEventListener('focus',refresh);window.removeEventListener('online',refresh);document.removeEventListener('visibilitychange',refresh)}
 },[baseAddress])
 const cngnFx=usePocketFxQuote(1,baseCngn?.address===baseAddress&&(baseCngn?.quantity??0)>0,'NGN',true)
 const quantity=baseCngn?.address===baseAddress?baseCngn?.quantity??null:null
 const fx=cngnFx.quote
 const valueUsd=quantity===0?0:quantity!=null&&fx&&!fx.stale&&fx.expiresAt>Date.now()&&fx.rate>0?quantity/fx.rate:null
 return {quantity,valueUsd,loading:!!baseAddress&&navigator.onLine!==false&&baseCngn?.address!==baseAddress,unavailable:quantity==null}
}
