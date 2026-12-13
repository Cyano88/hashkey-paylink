import {Bot, ChevronDown, MessageCircle, UsersRound} from 'lucide-react'
import {useSupportFiles} from './useSupportFiles'
import {useSupportTyping} from './useSupportTyping'
import {useCallback,useEffect,useRef,useState} from 'react'

import {usePrivy} from '@privy-io/react-auth'

import {useLocation} from 'react-router-dom'
import {XMarkIcon} from '@heroicons/react/24/outline'

import {Conversation,TypingIndicator,type ChatMessage} from './SupportConversation'
import PocketStyleSupportComposer from './PocketStyleSupportComposer'
import {developerSupportTopics,developerSupportOption,type DeveloperSupportOption} from '../lib/developerSupportFlow'



type Case={id:string;summary:string;status:string;humanSupport:boolean;staffJoined?:boolean;supportOptions?:DeveloperSupportOption[];messages:ChatMessage[]}

function readSelection(key:string){try{return localStorage.getItem(key)}catch{return null}}
function saveSelection(key:string,value:string){try{localStorage.setItem(key,value)}catch{/* Chat remains usable when storage is unavailable. */}}

function DeveloperSupportChat({visible,onClose}:{visible:boolean;onClose:()=>void}){

 const {ready,authenticated,user,getAccessToken}=usePrivy(),[projects,setProjects]=useState<Array<{id:string;name:string}>>([]),[projectId,setProject]=useState(''),[cases,setCases]=useState<Case[]>([]),[activeId,setActive]=useState(''),[message,setMessage]=useState(''),[error,setError]=useState(''),[loading,setLoading]=useState(true),[busy,setBusy]=useState(false)

 const storageKey='developer-support:'+user?.id
 const selected=useRef<string|null>(null),loadVersion=useRef(0)
 const drafts=useRef<Record<string,string>>({})

 const lock=useRef(false),request=useRef<{id:string;text:string;caseId:string;projectId:string;optionId?:string;attachmentKey?:string}>(),generation=useRef(0)

 const tokenReader=useRef(getAccessToken)
 useEffect(()=>{tokenReader.current=getAccessToken},[getAccessToken])
 const call=useCallback(async(url:string,body?:object)=>{const token=await tokenReader.current();if(!token)throw Error('Sign in to contact support.');const r=await fetch(url,{method:body?'POST':'GET',cache:'no-store',signal:AbortSignal.timeout(20000),headers:{authorization:'Bearer '+token,...(body?{'content-type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});const d=await r.json().catch(()=>null);if(!r.ok||!d?.ok)throw Error(d?.error||'Chat is temporarily unavailable. Try again shortly.');return d},[])

 useEffect(()=>{let live=true;setProjects([]);setProject('');drafts.current={};setCases([]);setActive('');setMessage('');if(!authenticated)return;setLoading(true);void call('/api/developer-projects').then(d=>{if(live){setProjects(d.projects||[]);setProject(d.projects?.find((p:{id:string})=>p.id===(new URLSearchParams(window.location.search).get('project')??readSelection(storageKey+':app')))?.id||(readSelection(storageKey+':app')===''?'':d.projects?.[0]?.id||''))}}).catch(e=>{if(live)setError(e.message)}).finally(()=>{if(live)setLoading(false)});return()=>{live=false}},[authenticated,user?.id,call])

 const refresh=useCallback(async()=>{if(!authenticated||loading)return;const current=generation.current,version=++loadVersion.current;try{const d=await call('/api/developer-support?projectId='+encodeURIComponent(projectId));if(current===generation.current&&version===loadVersion.current&&!lock.current){const rows:Case[]=d.cases||[];setCases(rows);if(selected.current===null||(selected.current&&!rows.some(c=>c.id===selected.current))){const saved=readSelection(storageKey+':case:'+projectId);const id=saved!==null&&(saved===''||rows.some(c=>c.id===saved))?saved:rows.find(c=>c.status!=='resolved')?.id||'';selected.current=id;setActive(id);setMessage(drafts.current[projectId+':'+id]||'')}setError('')}}catch(e){if(current===generation.current&&version===loadVersion.current)setError((e as Error).message)}},[projectId,call,authenticated,loading,storageKey])

 useEffect(()=>{generation.current++;selected.current=null;setCases([]);setActive('');setMessage('');request.current=undefined;if(!loading)saveSelection(storageKey+':app',projectId);void refresh();return()=>{generation.current++}},[refresh])
 useEffect(()=>{if(!visible)return;void refresh();const timer=window.setInterval(()=>{if(!document.hidden&&!lock.current)void refresh()},15000);return()=>window.clearInterval(timer)},[refresh,visible])

 const active=cases.find(c=>c.id===activeId)
 const files=useSupportFiles(projectId+':'+activeId,'projectId='+encodeURIComponent(projectId),getAccessToken)
 const presenceApi=useCallback((typing?:boolean)=>call('/api/developer-support?projectId='+encodeURIComponent(projectId)+(typing===undefined?'&presence='+encodeURIComponent(activeId):''),typing===undefined?undefined:{action:'typing',projectId,caseId:activeId,typing}),[call,projectId,activeId])
 const presence=useSupportTyping(presenceApi,visible&&Boolean(active?.humanSupport)&&active?.status!=='resolved')


 async function send(optionId?:string){
  if(lock.current||(!optionId&&!message.trim()&&!files.files.length))return
  lock.current=true;setBusy(true);setError('');const current=generation.current
  const attachmentKey=(!optionId||optionId==='human')?files.files.map(f=>f.key).join(','):''
  const text=optionId==='human'?message.trim():optionId?developerSupportOption(optionId)?.label||'':message.trim()
  if(!request.current||request.current.text!==text||request.current.caseId!==activeId||request.current.projectId!==projectId||request.current.optionId!==optionId||request.current.attachmentKey!==attachmentKey)request.current={id:crypto.randomUUID(),text,caseId:activeId,projectId,optionId,attachmentKey}
  try{const attachments=attachmentKey?await files.upload():[];const d=await call('/api/developer-support',{action:'message',projectId,message:text,optionId,caseId:activeId||undefined,newConversation:!activeId,requestId:request.current.id,attachments:attachments.map(f=>f.id)});if(current===generation.current){setCases(rows=>[d.case,...rows.filter(c=>c.id!==d.case.id)]);setActive(d.case.id);selected.current=d.case.id;saveSelection(storageKey+':case:'+projectId,d.case.id);loadVersion.current++;if(!optionId||optionId==='human'){setMessage('');files.clear();delete drafts.current[projectId+':'+activeId]}request.current=undefined}}catch(e){if(current===generation.current)setError((e as Error).message)}finally{lock.current=false;setBusy(false)}
 }

 const selectConversation=(id:string)=>{drafts.current[projectId+':'+activeId]=message;selected.current=id;saveSelection(storageKey+':case:'+projectId,id);setActive(id);setMessage(drafts.current[projectId+':'+id]||'');request.current=undefined}
 const choices=!active?.humanSupport&&active?.status!=='resolved'&&<div aria-label="Support topics" className={'flex shrink-0 flex-wrap gap-2 px-4 py-3 '+(active?'max-h-[32%] overflow-y-auto':'')}>{(active?.supportOptions||developerSupportTopics).map(option=><button type="button" key={option.id} disabled={busy} onClick={()=>void send(option.id)} className="inline-flex min-h-11 items-center gap-1.5 rounded-full border border-blue-200 px-3 py-2 text-xs font-medium text-blue-700 hover:bg-blue-50 disabled:opacity-40 dark:border-blue-400/40 dark:text-blue-200 dark:hover:bg-white/5">{option.id==='human'&&<UsersRound size={15}/>}{option.label}</button>)}</div>
 return <><header className="flex items-center justify-between border-b border-gray-100 px-5 py-4 dark:border-white/10"><div><h2 id="developer-support-title" className="flex items-center gap-2 text-sm font-semibold"><span className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-gray-950 text-white dark:bg-white dark:text-gray-950">{active?.humanSupport?<UsersRound size={17}/>:<Bot size={19}/>}</span>{active?.humanSupport?'Hash Support':'Hash PayLink assistant'}</h2><p className="mt-1 text-[11px] text-gray-500">{active?.status==='resolved'?'Conversation resolved':active?.humanSupport?(active.staffJoined?'Our team is here to help.':'Our team will reply here.'):'Automated replies'}</p></div><div className="flex items-center gap-1"><button type="button" onClick={onClose} aria-label="Minimize support chat" className="flex h-11 w-11 items-center justify-center rounded-xl text-gray-500 hover:bg-gray-100 dark:hover:bg-white/10"><XMarkIcon className="h-4 w-4"/></button></div></header>
 {files.previewDialog}
 {(error||files.error)&&<p role="alert" className="mx-4 mt-3 rounded-lg bg-red-50 p-2 text-xs text-red-700 dark:bg-red-500/10 dark:text-red-300">{error||files.error}</p>}
 {!ready||loading?<div role="status" aria-label="Loading support" className="m-4 flex-1 animate-pulse rounded-xl bg-gray-100 dark:bg-white/5"/>:<>
 {(projects.length>0||cases.length>0)&&<div className="flex items-center gap-2 border-b border-gray-100 px-4 py-2 dark:border-white/10">{projects.length>0&&<select aria-label="Support app" disabled={busy} value={projectId} onChange={e=>{drafts.current[projectId+':'+activeId]=message;setProject(e.target.value)}} className="min-h-11 min-w-0 flex-1 rounded-lg bg-transparent px-1 text-xs text-gray-500"><option value="">Your account</option>{projects.map(p=><option key={p.id} value={p.id}>{p.name}</option>)}</select>}{cases.length>0&&<select aria-label="Conversations" disabled={busy} value={activeId} onChange={e=>selectConversation(e.target.value)} className="min-h-11 max-w-[45%] rounded-lg bg-transparent px-1 text-xs text-gray-500"><option value="">New conversation</option>{cases.map(c=><option key={c.id} value={c.id}>{c.summary} - {c.status==='resolved'?'Resolved':'Open'}</option>)}</select>}</div>}
 <div className="min-h-0 flex-1 overflow-y-auto">{active?<Conversation compact messages={active.messages} conversationId={active.id} outgoing="user" customerName="You" staffName="Hash Support" onOpenAttachment={file=>void files.open(file,active.id)}/>:<div className="py-4">
   <p className="mx-4 max-w-[85%] rounded-2xl rounded-bl-sm bg-gray-100 px-4 py-3 text-sm leading-6 dark:bg-white/10">Hi! Choose a topic or select <strong>Talk to us</strong> for a person.</p>
   {choices}

  </div>}</div>
 {active&&choices}

 {presence.peerTyping&&<TypingIndicator label="Our team is typing..."/>}
 {active?.humanSupport&&!presence.peerTyping&&!active.staffJoined&&active.status!=='resolved'&&<p role="status" className="shrink-0 px-4 pt-3 text-center text-xs leading-5 text-gray-500 dark:text-gray-400">Waiting for our team.</p>}
 {active?.status==='resolved'?<button type="button" onClick={()=>selectConversation('')} className="m-4 min-h-11 rounded-full bg-gray-950 px-4 text-sm text-white dark:bg-white dark:text-gray-950">Start a new conversation</button>:<PocketStyleSupportComposer value={message} onChange={setMessage} onSend={()=>void send()} busy={busy} onTyping={presence.onTyping} onStopTyping={presence.stopTyping} files={files.files} onFiles={files.add} onRemoveFile={files.remove}/>}

 </>}
 </>
}
export default function DeveloperSupportWidget(){
 const {ready,authenticated,user}=usePrivy(),location=useLocation(),[open,setOpen]=useState(false),[opened,setOpened]=useState(false),panel=useRef<HTMLDivElement>(null),launcher=useRef<HTMLButtonElement>(null)
 useEffect(()=>{const restored=readSelection('developer-support:'+user?.id+':open')==='true';setOpen(restored);setOpened(restored)},[user?.id])
 useEffect(()=>{if(new URLSearchParams(location.search).get('support')==='open'){setOpened(true);setOpen(true)}},[location.search])
 useEffect(()=>{const show=()=>{saveSelection('developer-support:'+user?.id+':open','true');setOpened(true);setOpen(true)};window.addEventListener('developer-support-open',show);return()=>window.removeEventListener('developer-support-open',show)},[user?.id])
 useEffect(()=>{
  if(!open)return
  panel.current?.focus()
  const escape=(event:KeyboardEvent)=>{
   if(event.key==='Escape'&&!event.defaultPrevented&&document.activeElement===document.body){
    event.preventDefault()
    launcher.current?.click()
   }
  }
  document.addEventListener('keydown',escape)
  return()=>document.removeEventListener('keydown',escape)
 },[open])
 if(!ready||!authenticated)return null
 function close(){saveSelection('developer-support:'+user?.id+':open','false');setOpen(false);launcher.current?.focus()}
 return <div className="fixed bottom-5 right-4 z-50 sm:bottom-6 sm:right-6">{opened&&<div ref={panel} hidden={!open} role="dialog" aria-modal="false" aria-labelledby="developer-support-title" tabIndex={-1} onKeyDown={e=>{if(e.key==='Escape'){e.stopPropagation();close()}}} className={'absolute bottom-16 right-0 h-[min(600px,calc(100dvh-112px))] w-[min(384px,calc(100vw-32px))] overflow-hidden rounded-2xl border border-gray-200 bg-white text-gray-950 shadow-2xl outline-none dark:border-white/10 dark:bg-[#111216] dark:text-gray-100 '+(open?'flex flex-col':'hidden')}><DeveloperSupportChat key={user?.id} visible={open} onClose={close}/></div>}<button ref={launcher} type="button" title={open?'Minimize chat':'Chat with the Hash PayLink assistant'} aria-label={open?'Minimize support chat':'Open support chat'} aria-expanded={open} onClick={()=>{if(open)close();else{saveSelection('developer-support:'+user?.id+':open','true');setOpened(true);setOpen(true)}}} className="ml-auto flex h-12 w-12 items-center justify-center rounded-full bg-gray-950 text-sm font-medium text-white shadow-lg transition hover:bg-gray-800     dark:bg-white dark:text-gray-950 dark:hover:bg-gray-100">{open?<ChevronDown aria-hidden="true" size={22}/>:<MessageCircle aria-hidden="true" size={22}/>}</button></div>
}
