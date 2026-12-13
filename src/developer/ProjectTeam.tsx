import { useEffect, useRef, useState } from 'react'
import { usePrivy } from '@privy-io/react-auth'
import { Users, Plus, X, Eye, Wallet, Code2, Copy, Check } from 'lucide-react'

const roles = {
  viewer: ['Viewer', 'View payment amounts, dates, references and status.'],
  finance: ['Finance', 'View payments and merchant settlement amounts.'],
  developer: ['Developer', 'View payment references, dates, products and status.'],
}
type Member = {id:string; email:string; role:keyof typeof roles; state:'Active'|'Invited'|'Expired'}
type Project = {id:string; name:string; owner:boolean; members:Member[]}
type Payment = {recordId:string; createdAt:string; status:string; product?:string; amount?:string; asset?:string; settlement?:{amount:string; currency:string}}
const field = 'min-h-12 w-full rounded-xl border border-gray-200 bg-transparent px-3 text-sm dark:border-white/15'
export default function ProjectTeam({appId}:{appId?:string}) {
  const {getAccessToken} = usePrivy()
  const [projects,setProjects] = useState<Project[]>([])
  const [selected,setSelected] = useState('')
  const [email,setEmail] = useState('')
  const [role,setRole] = useState<Member['role']>('viewer')
  const [error,setError] = useState('')
  const [notice,setNotice] = useState('')
  const [busy,setBusy] = useState(true)
  const [payments,setPayments] = useState<Payment[]>([])
  const [cursor,setCursor] = useState('')
  const [confirm,setConfirm] = useState('')
  const invite = useRef<HTMLDialogElement>(null)
  function openInvite(){
    setError('');setNotice('');setEmail('');setRole('viewer');setConfirm('')
    invite.current?.showModal()
  }
  const requestId = useRef(0)
  const project = projects.find(item=>item.id===selected) ?? projects[0]
  const access = project?.members.find(member=>member.state==='Active')
  const canRead = project && !project.owner ? access : undefined
  const link = new URL(window.location.pathname,window.location.origin)
  link.searchParams.set('section','team')
  link.searchParams.set('environment','live')

  async function request(path:string,body?:object,signal?:AbortSignal) {
    const token = await getAccessToken()
    if (!token) throw Error('Sign in to view your team.')
    const directory=!body&&path==='?resource=team'
    const delays=[900,2400]
    for(let attempt=0;;attempt++){
      signal?.throwIfAborted()
      const timeout=AbortSignal.timeout(20000)
      let response:Response|undefined
      let result
      try {
        response=await fetch('/api/developer-projects'+path,{
          method:body?'POST':'GET',
          headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},
          body:body?JSON.stringify(body):undefined,cache:'no-store',
          signal:signal?AbortSignal.any([signal,timeout]):timeout
        })
        result=await response.json().catch(()=>null)
      }catch{
        signal?.throwIfAborted()
      }
      if(response?.ok&&result?.ok&&(!directory||Array.isArray(result.projects)))return result
      const status=response?.status
      if(status===401)throw Error('Sign in again to view your team.')
      if(status===403)throw Error('You do not have access to this team. Check the account and app you selected.')
      if(status===429)throw Error('Too many requests. Wait a minute, then try again.')
      // A write may already have succeeded even if its response was lost.
      const temporary=!response||response.status>=500||status===408||(response.ok&&!result)
      if(directory&&temporary&&attempt<delays.length&&!timeout.aborted){
        await new Promise(resolve=>setTimeout(resolve,delays[attempt]))
        continue
      }
      if(!temporary&&typeof result?.error==='string')throw Error(result.error)
      if(body)throw Error('We could not confirm this change. Close this dialog and refresh the team before trying again.')
      throw Error(directory?'Team members are temporarily unavailable. Check your connection and try again.':'Team payments are temporarily unavailable. Try again shortly.')
    }
  }
  async function refresh(action?:string,memberId?:string,signal?:AbortSignal) {
    const id=++requestId.current
    setBusy(true);setError('');setNotice('');setConfirm('')
    try {
      const data = action ? await request('',{action,projectId:project.id,memberId,email,role}) : await request('?resource=team',undefined,signal)
      if(id!==requestId.current)return
      setProjects(appId?data.projects.filter((item:Project)=>item.id===appId):data.projects.filter((item:Project)=>!item.owner))
      if(action==='team-invite'){invite.current?.close();setEmail('');setNotice('Invitation created. Copy the link and share it with the invited person.')}
      if(action==='team-remove')setNotice('Access removed.')
    } catch(reason) {
      if(id===requestId.current)setError((reason as Error).message)
    } finally { if(id===requestId.current)setBusy(false) }
  }
  useEffect(()=>{
    const controller=new AbortController()
    void refresh(undefined,undefined,controller.signal)
    return()=>{requestId.current++;controller.abort()}
  },[])
  async function loadPayments(next='') {
    const id=++requestId.current
    setBusy(true);setError('')
    try {
      const data=await request('?'+new URLSearchParams({resource:'team-payments',projectId:project.id,cursor:next}))
      if(id!==requestId.current)return
      setPayments(old=>next?[...old,...data.payments]:data.payments)
      setCursor(data.nextCursor||'')
    } catch(reason) {
      if(id===requestId.current){setPayments([]);setCursor('');setError((reason as Error).message)}
    } finally {if(id===requestId.current)setBusy(false)}
  }
  useEffect(()=>{
    setPayments([]);setCursor('')
    if (!canRead) return
    void loadPayments()
    const refreshVisible=()=>{if(!document.hidden)void loadPayments()}
    document.addEventListener('visibilitychange',refreshVisible)
    return ()=>document.removeEventListener('visibilitychange',refreshVisible)
  },[project?.id,canRead?.id])

  return <section className="max-w-4xl">
    <header className="flex flex-wrap items-center justify-between gap-4">
      <h1 className="text-2xl font-semibold tracking-tight">{appId?'Team':'Team invitations'}</h1>
      {project?.owner&&project.members.length>0&&<button disabled={busy} className="developer-primary" onClick={openInvite}><Plus size={16}/>Invite</button>}
      {!appId&&project&&<select aria-label="App" className={field+' max-w-xs'} disabled={busy} value={project.id} onChange={e=>{
        setSelected(e.target.value);setPayments([]);setCursor('');setConfirm('');setNotice('');setError('');setEmail('');setRole('viewer')
      }}>{projects.map(item=><option key={item.id} value={item.id}>{item.name}</option>)}</select>}
    </header>
    {busy&&!project?<div role="status" aria-label="Loading team" className="mx-auto mt-16 h-40 max-w-sm rounded-xl bg-gray-50 dark:bg-white/5"/>:busy&&<p role="status" className="mt-5 text-sm">Updating…</p>}
    {error&&!invite.current?.open&&<div role="alert" className="mt-5 text-sm text-red-600">{error} <button className="underline" onClick={()=>void (canRead?loadPayments():refresh())}>Refresh</button></div>}
    {notice&&<p role="status" className="mt-5 text-sm">{notice}</p>}
    {!busy&&!project&&!error&&appId&&<p role="alert" className="mt-6">This app is no longer listed for your account. Return to Apps and select it again.</p>}
    {!busy&&!project&&!error&&!appId&&<p className="mt-6">No invitations for this account. Sign in with the email your team invited.</p>}
    {project?.owner&&<>
      {!project.members.length&&<div className="mx-auto flex max-w-sm flex-col items-center px-3 py-16 text-center sm:py-28">
        <span className="rounded-2xl bg-gray-50 p-4 text-gray-500 dark:bg-white/5"><Users size={32}/></span>
        <h2 className="mt-5 text-lg font-semibold">Build your team</h2>
        <p className="mb-6 mt-2 text-sm leading-6 text-gray-500 dark:text-gray-400">Invite people to {project.name} and choose what they can view.</p>
        <button disabled={busy} className="developer-primary" onClick={openInvite}><Plus size={16}/>Invite</button>
      </div>}
      <dialog ref={invite} aria-labelledby="invite-title" className="team-invite" onCancel={e=>{if(busy)e.preventDefault()}} onClose={()=>{setError('');setEmail('');setRole('viewer')}}>
        <form onSubmit={e=>{e.preventDefault();if(!busy)void refresh('team-invite')}}>
          <div className="flex items-center justify-between gap-3">
            <h2 id="invite-title" className="text-xl font-semibold">Invite team member</h2>
            <button type="button" disabled={busy} className="grid h-11 w-11 shrink-0 place-items-center" aria-label="Close invitation" onClick={()=>invite.current?.close()}><X size={20}/></button>
          </div>
          <p className="break-words text-sm text-gray-500 dark:text-gray-400">Choose access for {project.name} only.</p>
          <label className="mt-6 block space-y-2 text-sm font-medium"><span>Email address</span>
            <input required disabled={busy} type="email" autoComplete="off" placeholder="name@company.com" value={email} maxLength={254} onChange={e=>setEmail(e.target.value)} className={field}/>
          </label>
          <fieldset className="mt-6" disabled={busy}>
            <legend className="mb-3 text-sm font-medium">Select role</legend>
            <div className="grid gap-3 sm:grid-cols-3">
              {Object.entries(roles).map(([key,[title,description]])=>{
                const Icon=key==='viewer'?Eye:key==='finance'?Wallet:Code2
                return <label key={key} className="team-role">
                  <input type="radio" name="role" value={key} checked={role===key} onChange={()=>setRole(key as Member['role'])} className="sr-only"/>
                  <span className="flex items-center gap-2 font-semibold"><Icon size={17}/>{title}{role===key&&<Check className="ml-auto" size={16}/>}</span>
                  <span className="mt-2 block text-xs leading-5 text-gray-500 dark:text-gray-400">{description}</span>
                </label>
              })}
            </div>
          </fieldset>
          <p className="mt-5 text-sm text-gray-500 dark:text-gray-400">Share the link after creating the invitation. Only this email can accept it within 7 days.</p>
          {error&&<p role="alert" className="mt-4 text-sm text-red-600 dark:text-red-400">{error}</p>}
          <footer className="mt-6 flex flex-wrap justify-end gap-4 border-t border-gray-200 pt-5 dark:border-white/10">
            <button className="min-h-11 text-sm" type="button" disabled={busy} onClick={()=>invite.current?.close()}>Cancel</button>
            <button disabled={busy||!email.trim()} className="developer-primary">{busy?'Creating...':'Create invitation'}</button>
          </footer>
        </form>
      </dialog>
      {project.members.some(item=>item.state==='Invited')&&<div className="my-6 flex flex-wrap items-center justify-between gap-3 text-sm"><span>Pending invitations expire in 7 days.</span>
        <button className="flex min-h-11 items-center gap-2 font-semibold" onClick={async()=>{try{await navigator.clipboard.writeText(link.href);setNotice('Team link copied.')}catch{setNotice(link.href)}}}><Copy size={15}/>Copy Team link</button></div>}
    </>}
    {project?.members.map(member=><section key={member.id} className="flex flex-wrap items-center justify-between gap-3 border-t border-gray-200 py-5 text-sm dark:border-white/15">
      <div><p className="break-all font-medium">{project.owner?member.email:project.name}</p><p className="mt-1 text-gray-500">{roles[member.role][0]} · {member.state}</p></div>
      {project.owner ? confirm===member.id ? <div className="flex gap-4"><button onClick={()=>setConfirm('')}>Cancel</button><button disabled={busy} className="text-red-600" onClick={()=>void refresh('team-remove',member.id)}>Confirm removal</button></div>
        : <button disabled={busy} className="min-h-11 font-medium" onClick={()=>setConfirm(member.id)}>Remove</button>
        : member.state==='Invited'&&<button disabled={busy} className="developer-primary" onClick={()=>void refresh('team-accept',member.id)}>Accept invitation</button>}
    </section>)}
    {canRead&&<section className="mt-6"><div className="flex items-center justify-between"><h2 className="font-semibold">Payments</h2><button disabled={busy} className="min-h-11 text-sm" onClick={()=>void loadPayments()}>Refresh</button></div>
      {!payments.length&&!busy&&!error&&<p className="mt-4 text-sm">No payments yet.</p>}
      {payments.map(row=><div key={row.recordId} className="flex flex-wrap justify-between gap-3 border-b border-gray-200 py-4 text-sm dark:border-white/10">
        <div><div className="break-all">{row.recordId}</div><div className="text-gray-500">{new Date(row.createdAt).toLocaleString()}</div></div>
        <div className="text-right"><div>{row.product || (row.amount ? row.amount+' '+row.asset : '')}</div><div>{row.status}</div>{row.settlement&&<div>Settlement {row.settlement.amount} {row.settlement.currency}</div>}</div>
      </div>)}
      {cursor&&<button disabled={busy} className="mt-4 min-h-11" onClick={()=>void loadPayments(cursor)}>Load more</button>}
    </section>}
  </section>
}
