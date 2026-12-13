import { useEffect, useRef, useState } from 'react'
import { usePrivy } from '@privy-io/react-auth'
import { ArrowLeft, Copy } from 'lucide-react'

const roles = {
  viewer: ['Viewer', 'View payment amounts, dates, references and status.'],
  finance: ['Finance', 'View payments and merchant settlement amounts.'],
  developer: ['Developer', 'View payment references, dates, products and status.'],
}
type Member = {id:string; email:string; role:keyof typeof roles; state:'Active'|'Invited'|'Expired'}
type Project = {id:string; name:string; owner:boolean; members:Member[]}
type Payment = {recordId:string; createdAt:string; status:string; product?:string; amount?:string; asset?:string; settlement?:{amount:string; currency:string}}
const field = 'min-h-12 w-full rounded-xl border border-gray-200 bg-transparent px-3 text-sm dark:border-white/15'
export default function ProjectTeam({onBack,appId}:{onBack?:()=>void;appId?:string}) {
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
  const requestId = useRef(0)
  const project = projects.find(item=>item.id===selected) ?? projects[0]
  const access = project?.members.find(member=>member.state==='Active')
  const canRead = project && !project.owner ? access : undefined
  const link = new URL(window.location.pathname,window.location.origin)
  link.searchParams.set('section','team')
  link.searchParams.set('environment','live')

  async function request(path:string,body?:object) {
    const token = await getAccessToken()
    if (!token) throw Error('Sign in to view your team.')
    const response = await fetch('/api/developer-projects'+path,{
      method:body?'POST':'GET',
      headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},
      body:body?JSON.stringify(body):undefined, cache:'no-store',signal:AbortSignal.timeout(20000)
    })
    const result = await response.json().catch(()=>null)
    if (!response.ok || !result?.ok) throw Error(result?.error || 'Could not load your team. Try again.')
    return result
  }
  async function refresh(action?:string,memberId?:string) {
    const id=++requestId.current
    setBusy(true);setError('');setNotice('');setConfirm('')
    try {
      const data = action ? await request('',{action,projectId:project.id,memberId,email,role}) : await request('?resource=team')
      if(id!==requestId.current)return
      setProjects(appId?data.projects.filter((item:Project)=>item.id===appId):data.projects)
      if(action==='team-invite'){setEmail('');setNotice('Invitation created. Share the Team link with the invited address.')}
      if(action==='team-remove')setNotice('Access removed.')
    } catch(reason) {
      if(id===requestId.current)setError((reason as Error).message)
    } finally { if(id===requestId.current)setBusy(false) }
  }
  useEffect(()=>{void refresh();return()=>{requestId.current++}},[])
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

  return <section className={appId?"max-w-3xl":"portal-console mx-auto max-w-3xl px-5 py-10"}>
    {onBack&&<button className="flex min-h-11 items-center gap-2 text-sm" onClick={onBack}><ArrowLeft size={16}/> Dashboard</button>}
    <header className="mt-6 flex flex-wrap items-center justify-between gap-4">
      <h1 className="text-3xl font-semibold tracking-tight">Team</h1>
      {!appId&&project&&<select aria-label="App" className={field+' max-w-xs'} disabled={busy} value={project.id} onChange={e=>{
        setSelected(e.target.value);setPayments([]);setCursor('');setConfirm('');setNotice('');setError('');setEmail('');setRole('viewer')
      }}>{projects.map(item=><option key={item.id} value={item.id}>{item.name}</option>)}</select>}
    </header>
    {busy&&<p role="status" className="mt-5 text-sm">Updating…</p>}
    {error&&<div role="alert" className="mt-5 text-sm text-red-600">{error} <button className="underline" onClick={()=>void (canRead?loadPayments():refresh())}>Refresh</button></div>}
    {notice&&<p role="status" className="mt-5 text-sm">{notice}</p>}
    {!busy&&!project&&!error&&<p className="mt-6">No invitations for this account. Sign in with the email your team invited.</p>}
    {project?.owner&&<>
      <form className="mt-8 space-y-4 rounded-2xl border border-gray-200 p-5 dark:border-white/15" onSubmit={e=>{e.preventDefault();void refresh('team-invite')}}>
        <h2 className="font-semibold">Invite to {project.name}</h2>
        <div className="grid gap-3 sm:grid-cols-[2fr_1fr]">
          <label className="space-y-2 text-sm"><span>Email address</span><input required disabled={busy} type="email" value={email} maxLength={254} onChange={e=>setEmail(e.target.value)} className={field}/></label>
          <label className="space-y-2 text-sm"><span>Role</span><select disabled={busy} value={role} onChange={e=>setRole(e.target.value as Member['role'])} className={field}>{Object.entries(roles).map(([key,[title]])=><option key={key} value={key}>{title}</option>)}</select></label>
        </div>
        <p className="text-sm text-gray-500">{roles[role][1]} Only you can manage refunds, keys, verification and team access.</p>
        <button disabled={busy} className="developer-primary">Create invitation</button>
      </form>
      <div className="my-6 flex flex-wrap items-center justify-between gap-3 text-sm"><span>Invitations expire in 7 days. Share this link after inviting someone.</span>
        <button className="flex min-h-11 items-center gap-2 font-semibold" onClick={async()=>{try{await navigator.clipboard.writeText(link.href);setNotice('Team link copied.')}catch{setNotice(link.href)}}}><Copy size={15}/>Copy Team link</button></div>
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
