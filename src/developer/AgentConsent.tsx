import {useEffect,useState} from 'react'
import {Building2,Check,UserRound,Plug} from 'lucide-react'
import {usePrivy} from '@privy-io/react-auth'
import PocketEmailLogin from '../pocket/components/PocketEmailLogin'

type Review={client:string;callback:string;profiles:{id:string;name:string}[]}
export default function AgentConsent(){
 const {ready,authenticated,getAccessToken,user}=usePrivy()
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
 },[id,ready,authenticated,user?.id])
 async function respond(action:'approve'|'deny'){
  setBusy(true)
  try{
   const result=await request(action)
   const url=new URL(result.redirect)
   if(!review||url.origin+url.pathname!==new URL(review.callback).origin+new URL(review.callback).pathname)throw Error()
   location.assign(url.href)
  }catch{setError('Could not complete this request. Connect again from your agent.');setBusy(false)}
 }
 return <main className="portal-console min-h-screen px-5 py-8 text-gray-950 dark:text-white sm:py-16">
  <div className="mx-auto max-w-md">
   <div className="mb-7 flex items-center justify-center gap-2 text-sm font-semibold"><img src="/hash-logo-transparent.png" alt="" className="h-7 w-7 dark:invert"/>Hash PayLink</div>
   {!ready?<p>Loading sign-in...</p>:!authenticated?<PocketEmailLogin context="developer"/>:error?<p role="alert">{error}</p>:!review?<p>Loading request...</p>:<>
    <div className="mb-4 flex justify-center"><Plug size={24} aria-hidden/></div>
    <h1 className="break-words text-center text-2xl font-semibold tracking-tight">Connect {review.client}</h1>
    <p className="mt-3 text-center text-sm leading-6 text-gray-600 dark:text-gray-300">Allow this agent to read and simulate payments, earnings and withdrawals for up to 30 days. Live funds and API keys stay private.</p>
    <fieldset disabled={busy} className="mt-7">
     <legend className="mb-3 text-sm font-semibold">Choose a sandbox profile</legend>
     <div className="divide-y divide-gray-200 overflow-hidden rounded-xl border border-gray-200 dark:divide-white/10 dark:border-white/10">
      {review.profiles.map(p=>{
       const Icon=p.id==='personal'?UserRound:Building2
       return <label key={p.id} className="flex min-h-14 cursor-pointer items-center gap-3 px-4 py-3 text-sm font-medium focus-within:ring-2 focus-within:ring-inset hover:bg-gray-50 dark:hover:bg-white/5">
        <input type="radio" name="profile" className="sr-only" checked={profile===p.id} onChange={()=>setProfile(p.id)}/>
        <Icon size={18} className="shrink-0" aria-hidden/><span className="min-w-0 flex-1 break-words">{p.name}</span>
        {profile===p.id&&<Check size={18} aria-hidden/>}
       </label>
      })}
     </div>
    </fieldset>
    <p className="mt-5 text-sm leading-5 text-gray-600 dark:text-gray-400">The agent provided its name. Only approve a request you started on this computer.</p>
    <details className="mt-2 text-xs"><summary className="cursor-pointer py-2">Connection details</summary><code className="block break-all">{review.callback}</code></details>
    <button disabled={busy||!profile} onClick={()=>void respond('approve')} className="developer-primary mt-5 w-full disabled:opacity-50">Allow sandbox access</button>
    <button disabled={busy} className="mt-2 min-h-12 w-full text-sm font-medium" onClick={()=>void respond('deny')}>Cancel</button>
   </>}
  </div>
 </main>
}
