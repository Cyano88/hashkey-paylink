import {useEffect,useRef,useState} from 'react'
import {crossBridgeRequest} from '../api/pocketCrossBridgeClient'
import {trackPocketOperation} from '../lib/pocketOperationRecovery'
type Capability={owner:string;enabled:boolean;error:string;at:number;data?:any}
const cache=new Map<string,Capability>(),inFlight=new Map<string,Promise<any>>()
const currentCached=(owner:string)=>{const value=cache.get(owner);return value&&Date.now()-value.at<30000?value:null}
export function warmPocketCrossBridgeCapabilities(owner:string,getAccessToken:()=>Promise<string|null>){
 const cached=currentCached(owner);if(cached)return Promise.resolve(cached.data||{enabled:cached.enabled,pending:[]})
 const pending=inFlight.get(owner);if(pending)return pending
 const request=crossBridgeRequest(getAccessToken).then(data=>{if(typeof data.enabled!=='boolean')throw Error('Bridge availability could not be checked.');cache.set(owner,{owner,enabled:data.enabled,error:'',at:Date.now(),data});return data}).finally(()=>{if(inFlight.get(owner)===request)inFlight.delete(owner)})
 inFlight.set(owner,request);return request
}
/** Unknown capability is not a disabled route. Keep the chosen screen stable across token refreshes. */
export default function usePocketCrossBridgeCapabilities(authenticated:boolean,owner:string,getAccessToken:()=>Promise<string|null>){
 const token=useRef(getAccessToken);token.current=getAccessToken
 const [snapshot,setSnapshot]=useState<Capability|null>(()=>authenticated?(cache.get(owner)??null):null)
 useEffect(()=>{
  if(!authenticated||!owner)return
  let disposed=false,timer:ReturnType<typeof setTimeout>|undefined
  const load=async()=>{try{
   const data=await warmPocketCrossBridgeCapabilities(owner,()=>token.current())
   if(disposed)return
   if(typeof data.enabled!=='boolean')throw Error('Bridge availability could not be checked.')
   for(const saved of data.pending||[])trackPocketOperation(owner,'bridge',saved,['completed','failed','refunded','cancelled','not_submitted'].includes(saved.status)?saved.status:'processing')
   setSnapshot({owner,enabled:data.enabled,error:'',at:Date.now()})
  }catch{if(!disposed){setSnapshot(old=>old?.owner===owner&&old.error===''?old:{owner,at:Date.now(),enabled:false,error:'Unable to load bridges. Reconnecting...'});timer=setTimeout(load,5000)}}}
  void load()
  return()=>{disposed=true;clearTimeout(timer)}
 },[authenticated,owner])
 const current=authenticated&&snapshot?.owner===owner?snapshot:null
 return {ready:!!current&&!current.error,enabled:current?.enabled===true,error:current?.error||''}
}
