import HashPayLinkBrand from './HashPayLinkBrand'
import {useEffect,useState,useRef} from 'react'
import {Building2,Check,UserRound,Plug} from 'lucide-react'
import {usePrivy} from '@privy-io/react-auth'
import PocketEmailLogin from '../pocket/components/PocketEmailLogin'

// A local OAuth client must never have the authenticated portal as its opener.
// The opaque sandbox can open and close its own popup but cannot navigate the portal.
const callbackHost = `<script>
addEventListener('message', event => {
 if(event.source!==parent || !event.ports[0])return
 const port=event.ports[0]
 const child=open('about:blank','_blank','popup,width=440,height=260')
 port.onmessage=({data})=>{
  if(!data){child?.close();port.close();return}
  if(!child||child.closed){port.postMessage(false);return}
  try{child.location.replace(data);port.postMessage(true)}catch{child.close();port.postMessage(false)}
 }
})
</script>`
function handoff(port:MessagePort,url:string){
 return new Promise<boolean>(resolve=>{
  const timer=setTimeout(()=>resolve(false),2000)
  port.onmessage=e=>{clearTimeout(timer);resolve(e.data===true)}
  port.postMessage(url)
 })
}

type Review={client:string;callback:string;profiles:{id:string;name:string}[]}
export default function AgentConsent(){
 const {ready,authenticated,getAccessToken,user}=usePrivy()
 const id=new URLSearchParams(location.search).get('id')
 const [review,setReview]=useState<Review>()
 const [profile,setProfile]=useState('')
 const [error,setError]=useState('')
 const [busy,setBusy]=useState(false)
 const [connected,setConnected]=useState(false)
 const attempt=useRef(0)
 const host=useRef<HTMLIFrameElement>(null)
 const popup=useRef<MessagePort|null>(null)
 useEffect(()=>()=>{
  attempt.current++
  popup.current?.postMessage(null)
  popup.current=null
 },[id,user?.id])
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
  setConnected(false)
  setBusy(false)
  setError('')
  if(ready&&authenticated)void request('review').then(data=>{
   if(!active)return
   setReview(data)
   setProfile(data.profiles.length===1?data.profiles[0].id:'')
  }).catch(()=>{if(active)setError('Request unavailable. Connect again from your agent.')})
  return ()=>{active=false}
 },[id,ready,authenticated,user?.id])
 async function respond(action:'approve'|'deny'){
  if(busy)return
  setBusy(true)
  const current=++attempt.current
  const channel=action==='approve'&&host.current?.contentWindow?new MessageChannel():null
  const child=channel?.port1
  if(channel){
   popup.current=channel.port1
   host.current?.contentWindow?.postMessage('open','*',[channel.port2])
  }
  try{
   const result=await request(action)
   if(current!==attempt.current)return
   const url=new URL(result.redirect)
   if(!review||url.origin+url.pathname!==new URL(review.callback).origin+new URL(review.callback).pathname)throw Error()
   const opened=child&&await handoff(child,url.href)
   if(current!==attempt.current)return
   if(!opened){child?.postMessage(null);location.replace(url.href);return}
   const deadline=Date.now()+60000
   for(let delay=350;Date.now()<deadline;delay=Math.min(4000,delay*2)){
    await new Promise(resolve=>setTimeout(resolve,delay))
    if(current!==attempt.current)return
    const status=await request('status')
    if(current!==attempt.current)return
    if(status.connected){
     child?.postMessage(null)
     popup.current=null
     setConnected(true)
     return
    }
   }
   throw Error()
  }catch{
   child?.postMessage(null)
   if(current!==attempt.current)return
   setError('Connection unconfirmed. Check your agent before trying again.')
   setBusy(false)
  }
 }
 return <main className="portal-console min-h-screen px-5 py-8 text-gray-950 dark:text-white sm:py-16">
  <iframe hidden title="Local agent callback" ref={host} sandbox="allow-scripts allow-popups" srcDoc={callbackHost}/>
  <div className="mx-auto max-w-md">
   <div className="mb-7 flex justify-center text-base"><HashPayLinkBrand/></div>
   {!ready?<p>Loading sign-in...</p>:!authenticated?<PocketEmailLogin context="developer"/>:error?<p role="alert">{error}</p>:!review?<p>Loading request...</p>:connected?<section role="status" className="pt-12 text-center">
    <span className="mx-auto grid h-14 w-14 place-items-center rounded-full bg-green-600 text-white"><Check size={30} aria-hidden/></span>
    <h1 className="mt-6 break-words text-2xl font-semibold tracking-tight">{review.client} connected</h1>
    <p className="mt-3 break-words text-sm leading-6 text-gray-600 dark:text-gray-300">Sandbox access is active for {review.profiles.find(p=>p.id===profile)?.name}.</p>
    <a href="/?environment=test" className="developer-primary mt-7 flex min-h-12 w-full items-center justify-center">Back to Hash PayLink</a>
   </section>:<>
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
    <button disabled={busy||!profile} onClick={()=>void respond('approve')} className="developer-primary mt-5 w-full disabled:opacity-50">{busy?'Connecting?':'Allow sandbox access'}</button>
    <button disabled={busy} className="mt-2 min-h-12 w-full text-sm font-medium" onClick={()=>void respond('deny')}>Cancel</button>
   </>}
  </div>
 </main>
}
