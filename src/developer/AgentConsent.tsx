import {useEffect,useState} from 'react'
import {usePrivy} from '@privy-io/react-auth'
import PocketEmailLogin from '../pocket/components/PocketEmailLogin'

type Review={client:string;callback:string;profiles:{id:string;name:string}[]}
export default function AgentConsent(){
 const {ready,authenticated,getAccessToken}=usePrivy()
 const id=new URLSearchParams(location.search).get('id')
 const [review,setReview]=useState<Review>()
 const [profile,setProfile]=useState('')
 const [error,setError]=useState('')
 const [busy,setBusy]=useState(false)
 async function request(action:string){
  const token=await getAccessToken()
  if(!token)throw Error()
  const res=await fetch('/api/mcp/consent',{method:'POST',headers:{authorization:'Bearer '+token,'content-type':'application/json'},body:JSON.stringify({action,id,profile})})
  if(!res.ok)throw Error()
  return res.json()
 }
 useEffect(()=>{
  let active=true
  setReview(undefined)
  setError('')
  if(ready&&authenticated)void request('review').then(data=>{
   if(!active)return
   setReview(data)
   setProfile(data.profiles.length===1?data.profiles[0].id:'')
  }).catch(()=>{if(active)setError('Request unavailable. Connect again from your agent.')})
  return ()=>{active=false}
 },[id,ready,authenticated])
 async function respond(action:'approve'|'deny'){
  setBusy(true)
  try{
   const result=await request(action)
   const url=new URL(result.redirect)
   if(!review||url.origin+url.pathname!==new URL(review.callback).origin+new URL(review.callback).pathname)throw Error()
   location.assign(url.href)
  }catch{setError('Could not complete this request. Connect again from your agent.');setBusy(false)}
 }
 return <main className="mx-auto max-w-md px-5 py-12 text-gray-950 dark:text-white">
  <h1 className="mb-5 text-2xl font-semibold">Connect AI agent</h1>
  {!ready?<p>Loading sign-in...</p>:!authenticated?<PocketEmailLogin context="developer"/>:error?<p role="alert">{error}</p>:!review?<p>Loading request...</p>:<>
   <p className="break-words text-lg font-medium">{review.client}</p>
   <p className="mt-2 text-sm leading-6">Allow this agent to read and simulate payments, earnings and withdrawals in one sandbox. Live payments, wallets and keys stay private.</p>
   <label className="mt-6 block text-sm font-medium">Sandbox profile</label>
   {review.profiles.map(p=><label key={p.id} className="mt-2 flex cursor-pointer items-center gap-3 rounded-xl border border-gray-200 p-4 text-sm dark:border-white/10">
    <input type="radio" name="profile" checked={profile===p.id} onChange={()=>setProfile(p.id)}/>{p.name}
   </label>)}
   <p className="my-5 text-sm leading-6 text-gray-500 dark:text-gray-400">Only approve a connection you started on this computer. The agent supplied its name. Access lasts up to 30 days.</p>
   <code className="block break-all text-xs">{review.callback}</code>
   <button disabled={busy||!profile} onClick={()=>void respond('approve')} className="developer-primary mt-6 w-full disabled:opacity-50">Allow sandbox access</button>
   <button disabled={busy} className="mt-2 min-h-12 w-full text-sm" onClick={()=>void respond('deny')}>Cancel</button>
  </>}
 </main>
}
