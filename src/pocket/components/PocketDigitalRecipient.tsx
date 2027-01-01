import {Check} from './PocketIcons'
﻿import {createContext,useContext,useEffect,useRef,useState} from 'react'
import {isPocketId} from '../lib/pocketId'
import {POCKET_API} from '../lib/pocketSchemas'
import {pocketWalletAddressCode} from '../lib/pocketWalletAddressCode'
import {PocketRecipientLookup} from './PocketContentSkeletons'
import PocketSendAddressInput from './PocketSendAddressInput'
import {pocketPercentage} from '../lib/pocketAmountPresets'
import {pocketAssetIcon} from './pocketAssetIcon'
import type {ReactNode} from 'react'

export const SendRecipientContext=createContext<{current:{owner:string;id:string}|null}|null>(null)
type Match={address:string;network:string;pocketId:string;name:string}
export function PocketRecipientIdentity({resolved}:{resolved:{name:string;pocketId:string}}){
 return <div role="status" className="flex items-center gap-2 rounded-xl bg-gray-50 px-3 py-2 text-xs font-semibold text-gray-900 dark:bg-white/[0.04] dark:text-white">
  <Check className="h-3.5 w-3.5 shrink-0 text-gray-600 dark:text-gray-300"/>
  <span className="truncate">{resolved.name}</span>
  <span className="ml-auto shrink-0 text-[10px] text-gray-500 dark:text-gray-400">Pocket {resolved.pocketId}</span>
 </div>
}

type Input={owner:string;network:string;asset:string;address:string;change(value:string):void;getAccessToken():Promise<string|null>;disabled?:boolean;initialId?:string}
function valid(address:string,network:string){
 try{return !!address && pocketWalletAddressCode(address,network)===address}catch{return false}
}
const same=(a:string,b:string,n:string)=>n==='solana'?a===b:a.toLowerCase()===b.toLowerCase()

export function useDigitalRecipient(p:Input){
 const scope=JSON.stringify([p.owner,p.network,p.asset])
 const carried=useContext(SendRecipientContext)
 const [entry,setEntry]=useState(()=>({scope,id:p.initialId||(carried?.current?.owner===p.owner?carried.current.id:'')}))
 const raw=entry.scope===scope?entry.id:''
 const id=raw.replace(/^@/,'').toLowerCase()
 const [retry,setRetry]=useState(0)
 const query=id||p.address
 const byId=!!raw
 const key=JSON.stringify([scope,byId,query,retry])
 const [response,setResponse]=useState<{key:string;match?:Match;error?:string}>()
 const current=useRef({p,key});current.current={p,key}
 const addressValid=valid(p.address,p.network)
 const eligible=byId?isPocketId(id):addressValid
 const result=response?.key===key?response:undefined
 const match=result?.match
 useEffect(()=>{if(carried)carried.current=byId&&match?{owner:p.owner,id:raw}:null},[carried,byId,match,raw,p.owner])
 const [blurred,setBlurred]=useState(false)
 const lastEdit=useRef(0)
 const edit=(id:string,address:string)=>{
  lastEdit.current++
  current.current.key=''
  setResponse(undefined)
  setBlurred(false)
  setEntry({scope,id})
  p.change(address)
 }
 useEffect(()=>{
  if(entry.scope!==scope){setEntry({scope,id:''});setResponse(undefined);setBlurred(false)}
 },[scope,entry.scope])
 useEffect(()=>{
  if(p.disabled||!eligible||result||!p.owner)return
  const controller=new AbortController()
  const active=()=>!controller.signal.aborted&&current.current.key===key&&!current.current.p.disabled
  let deadline:number|undefined
  const timer=window.setTimeout(async()=>{
   deadline=window.setTimeout(()=>{
    if(active())setResponse({key,error:byId?'Could not check this Pocket ID.':undefined})
    controller.abort()
   },8000)
   try{
    const token=await current.current.p.getAccessToken()
    if(!token)throw Error()
    if(!active())return
    const body=byId?{action:'resolve-recipient',digitalAssets:true,pocketId:id,network:p.network}:{action:'resolve-address',address:query,network:p.network}
    const res=await fetch(POCKET_API.requests,{method:'POST',cache:'no-store',headers:{authorization:'Bearer '+token,'content-type':'application/json'},body:JSON.stringify(body),signal:controller.signal})
    const data=await res.json()
    if(!active())return
    if(!res.ok||!data.ok){
     if(byId&&[400,404,409].includes(res.status)){
      const error=res.status===409?'This user has no wallet on this network.':res.status===404?'Pocket ID not found.':/own Pocket ID|another Pocket user/i.test(data.error?.message||'')?'Choose another Pocket user.':'Check the Pocket ID and network.'
      setResponse({key,error});return
     }
     throw Error()
    }
    const r=data.recipient
    if(!byId&&!r){setResponse({key});return}
    if(!r||(byId&&!/^\d{6,12}$/.test(id)&&r.pocketId?.toLowerCase()!==id)||r.network!==p.network||!isPocketId(r.pocketId)||!valid(r.address,p.network)||(!byId&&!same(query,r.address,p.network)))throw Error()
    const name=typeof r.name==='string'&&/^[^@\s]+\.\.\.[^@\s]*@[^@\s]+$/.test(r.name)?r.name:'Pocket user'
    setResponse({key,match:{...r,name}})
    if(byId)current.current.p.change(r.address)
   }catch{
    if(active())setResponse({key,error:byId?'Could not check this Pocket ID.':undefined})
   }finally{clearTimeout(deadline)}
  },byId?350:120)
  return()=>{clearTimeout(timer);clearTimeout(deadline);controller.abort()}
 },[key,eligible,p.disabled,result])
 const ready=addressValid&&(!byId||!!match&&same(match.address,p.address,p.network))
 const error=result?.error||(blurred&&query&&!eligible?(byId?'Enter a valid Pocket ID.':p.network==='solana'?'Enter a valid Solana address.':'Enter a valid wallet address for this network.'):'')
 const busy=byId&&eligible&&!result&&!p.disabled
 const revision=lastEdit.current
 const fields=<div className="space-y-3" onBlur={()=>setBlurred(true)}>
  <PocketSendAddressInput key={scope} allowId network={p.network} value={raw||p.address} disabled={p.disabled} onChange={value=>{
   if(revision!==lastEdit.current||current.current.p.network!==p.network||current.current.p.disabled)return
   if(value.startsWith('@')||value.length<=20&&!/^0x/i.test(value))edit(value,'')
   else edit('',value)
  }}/>
  {busy?<div className="relative h-5"><PocketRecipientLookup label="Looking up Pocket ID"/></div>:match&&ready?<PocketRecipientIdentity key={key} resolved={match}/>:null}
 </div>
 return {fields,ready,match:ready?match:undefined,error,busy,clear:()=>edit('',''),retry:result?.error==='Could not check this Pocket ID.'?()=>setRetry(x=>x+1):undefined}
}

export function SendAvailable({symbol,children}:{symbol:string;children:ReactNode}){
 return <div className="flex items-center justify-between gap-2 rounded-full bg-gray-50 px-4 py-3 dark:bg-[#0D0D0D]"><span className="send-label">Available</span><span className="flex items-center gap-1.5 text-sm font-medium tabular-nums [&>img]:h-4 [&>img]:w-4">{pocketAssetIcon(symbol)}{children}</span></div>
}
export function sendPresets(balance:number|string|null|undefined,decimals:number,change:(amount:string)=>void){
 return {disabled:balance==null||!(Number(balance)>0),busy:false,error:'',clearError(){},select(percent:number){if(balance!=null&&Number(balance)>0)change(pocketPercentage(balance,decimals,percent))}}
}
export function SendError({message,retry}:{message?:string|null;retry?:()=>void}){
 return message?<p role="alert" className="pocket-bank-payment-error px-2">{message}{retry&&<button type="button" className="ml-2 underline" onClick={retry}>Retry</button>}</p>:null
}
