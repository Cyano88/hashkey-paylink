import {AgreementDialog,ApplicationSummary} from './BusinessApplicationReview'
import {agreementVersion,businessAgreement,verificationIssues,areas} from './businessAgreement'
import VerifiedMark from './VerifiedMark'
import {BUILDER_COUNTRIES} from '../lib/builderCountries'
import {useEffect,useRef,useState,useImperativeHandle,type Ref} from 'react'
import {Upload,FileCheck2,Check,Building2,Files,UsersRound,ClipboardCheck,Clock3} from 'lucide-react'
import {usePrivy} from '@privy-io/react-auth'
import {isRequiredBusinessDocument,businessDocumentSlots,emptyBusinessApplication,emptyBusinessOwner,type BusinessApplication,type BusinessOwner,type BusinessVerification,type VerificationDocument} from './verificationTypes'
const countries=BUILDER_COUNTRIES.map(({code,name})=>({value:code,label:name}))
const stages=[
 {title:'Business details',hint:'Provide your business information and relevant details.',icon:Building2},
 {title:'Documentation',hint:'Upload the required business documents.',icon:Files},
 {title:'Beneficial owners',hint:'Add individuals who own or control the company.',icon:UsersRound},
 {title:'Review and submit',hint:'Confirm and submit your information.',icon:ClipboardCheck},
]
const input='verification-input'
export default function BusinessVerificationPanel({marketplace,onDone,exitRef,profileCountry,projectId,onDirty,onChanged,onBusy}:{marketplace:boolean;onDone:()=>void;exitRef?:Ref<{save:()=>Promise<boolean>;readonly:boolean}>;profileCountry?:string;projectId:string;onDirty:(dirty:boolean)=>void;onChanged:()=>void;onBusy:(busy:boolean)=>void}){
 const {getAccessToken,user}=usePrivy()
 const [application,setApplication]=useState<BusinessApplication>(emptyBusinessApplication),[verification,setVerification]=useState<BusinessVerification>()
 const [step,setStep]=useState(0),[loading,setLoading]=useState(true),[busy,setBusy]=useState(false),[dirty,setDirty]=useState(false),[error,setError]=useState(''),[notice,setNotice]=useState(''),[draggedSlot,setDraggedSlot]=useState('')
 const [savingAction,setSavingAction]=useState<'draft'|'submit'|null>(null)
 const [acceptedAgreement,setAcceptedAgreement]=useState('')
 const [showAgreement,setShowAgreement]=useState(false)
 const [editing,setEditing]=useState(false)
 const [savedStep,setSavedStep]=useState(0)
 const generation=useRef(0),lock=useRef(false),form=useRef<HTMLFormElement>(null)
 const readonly=verification?.status==='submitted'||verification?.status==='approved'
 async function request(action:string,extra:Record<string,unknown>={}){const token=await getAccessToken();if(!token)throw Error('Sign in again to continue.');const response=await fetch('/api/developer-projects',{method:'POST',headers:{authorization:'Bearer '+token,'content-type':'application/json'},body:JSON.stringify({action,projectId,...extra}),signal:AbortSignal.timeout(20000)});const data=await response.json().catch(()=>null);if(!response.ok||!data?.ok)throw Error(data?.error||'Business verification is temporarily unavailable.');return data}
 function changed(next:BusinessApplication,attestation=false){setApplication(attestation?next:{...next,attested:false});setDirty(true);onDirty(true);setNotice('')}
 async function load(){const current=++generation.current;setLoading(true);setError('');try{const data=await request('verification-read');if(current!==generation.current)return;setVerification(data.verification);setAcceptedAgreement(data.acceptedAgreement||'');const app=data.application?{...emptyBusinessApplication(),...data.application,attested:false}:{...emptyBusinessApplication(),country:profileCountry||''}
 const issues=verificationIssues(app,data.verification.documents)
 const resume=issues.findIndex(Boolean)
 const target=resume<0?3:resume
 setSavedStep(target);setApplication(app);setStep(data.verification.feedback?Math.max(0,areas.findIndex(a=>a===data.verification.correctionArea)):target);setEditing(false);setChangeArea('');setDirty(false);onDirty(false)}catch(e){if(current===generation.current)setError((e as Error).message)}finally{if(current===generation.current)setLoading(false)}}
 useEffect(()=>{void load();return()=>{generation.current++}},[projectId,user?.id]) // eslint-disable-line react-hooks/exhaustive-deps
 useEffect(()=>{const leave=(e:BeforeUnloadEvent)=>{if(dirty){e.preventDefault();e.returnValue=''}};window.addEventListener('beforeunload',leave);return()=>window.removeEventListener('beforeunload',leave)},[dirty])
 const [changeArea,setChangeArea]=useState('')
 useImperativeHandle(exitRef,()=>({readonly,save:async()=>!dirty || await save()}))
 async function requestUpdate(){
  if(!verification||!changeArea||lock.current)return
  lock.current=true;setBusy(true);onBusy(true);setError('')
  try{
   const data=await request('verification-request-change',{area:changeArea,revision:verification.revision})
   setVerification(data.verification);setChangeArea('');onChanged()
  }catch(e){setError((e as Error).message)}
  finally{lock.current=false;setBusy(false);onBusy(false)}
 }
 async function save(submit=false){if(lock.current||!verification)return false;lock.current=true;setSavingAction(submit?'submit':'draft');setBusy(true);onBusy(true);setError('');setNotice('');try{const data=await request(submit?'verification-submit':'verification-save',{application,revision:verification.revision,...(submit?{agreement:{accepted:true,version:agreementVersion,text:businessAgreement(application.companyName,marketplace)}}:{})})
 setVerification(data.verification)
 if(submit)setAcceptedAgreement(businessAgreement(application.companyName,marketplace))
 const incomplete=verificationIssues(application,data.verification.documents).findIndex(Boolean)
 setSavedStep(incomplete<0?3:incomplete)
 setDirty(false);onDirty(false);setNotice(submit?'Your application has been submitted for review.':'Draft saved.');onChanged();return true}catch(e){
 if(submit){
  try{
   const check=await request('verification-read')
   if(['submitted','approved'].includes(check.verification.status)){
    setVerification(check.verification);setDirty(false);onDirty(false);onChanged();return true
   }
  }catch{setError('We could not confirm submission. Reopen verification to check the status before retrying.');return false}
 }
 setError((e as Error).message);return false}finally{setShowAgreement(false);setSavingAction(null);lock.current=false;setBusy(false);onBusy(false)}}
 async function upload(slot:string,file?:File){if(!file||!verification||lock.current)return;if(file.size===0){setError('Choose a file that is not empty.');return}if(file.size>5*1024*1024){setError('Choose a file up to 5 MB.');return}lock.current=true;setBusy(true);onBusy(true);setError('');setNotice('');try{const token=await getAccessToken();if(!token)throw Error('Sign in again to upload.');const query=new URLSearchParams({projectId,slot,revision:String(verification.revision)});const response=await fetch('/api/developer-verification/documents?'+query,{method:'POST',headers:{authorization:'Bearer '+token,'content-type':'application/octet-stream','x-file-name':file.name.replace(/[^\x20-\x7E]/g,'_')},body:file,signal:AbortSignal.timeout(60000)});const data=await response.json().catch(()=>null);if(!response.ok||!data?.ok)throw Error(data?.error||'The document could not be uploaded.');setVerification(data.verification);setApplication(a=>({...a,attested:false}));setNotice('Document uploaded.')}catch(e){setError((e as Error).message)}finally{lock.current=false;setBusy(false);onBusy(false)}}
 async function download(doc:VerificationDocument){if(lock.current)return;lock.current=true;setBusy(true);onBusy(true);setError('');try{const token=await getAccessToken();if(!token)throw Error('Sign in again.');const response=await fetch('/api/developer-projects',{method:'POST',headers:{authorization:'Bearer '+token,'content-type':'application/json'},body:JSON.stringify({action:'verification-download',projectId,documentId:doc.id}),signal:AbortSignal.timeout(30000)});if(!response.ok)throw Error('Document could not be downloaded.');const url=URL.createObjectURL(await response.blob()),a=document.createElement('a');a.href=url;a.download=doc.name;a.click();setTimeout(()=>URL.revokeObjectURL(url),1000)}catch(e){setError((e as Error).message)}finally{lock.current=false;setBusy(false);onBusy(false)}}
 function country(label:string,value:string,onChange:(value:string)=>void){return <label className="verification-field">{label}<span className="verification-required" aria-hidden="true"> *</span><select aria-label={label} disabled={label==='Country of registration'&&Boolean(profileCountry)&&profileCountry===value} className={input} value={value} onChange={e=>onChange(e.target.value)} required>{!countries.some(c=>c.value===value)&&<option value={value}>{value||'Choose country'}</option>}{countries.map(c=><option key={c.value} value={c.value}>{c.label}</option>)}</select></label>}
 function field(label:string,value:string,onChange:(value:string)=>void,type='text',required=true){return <label className="verification-field">{label}{required&&<span className="verification-required" aria-hidden="true"> *</span>}<input aria-label={label} className={input} value={value} type={type} required={required} maxLength={type==='date'?10:1500} onChange={e=>onChange(e.target.value)}/></label>}
 function documentField(slot:string,label:string){
  const doc=verification?.documents.find(d=>d.slot===slot)
  const optional=!isRequiredBusinessDocument(slot)
  const help=slot==='incorporation'?'Your official business registration certificate.':slot==='articles'?'Company articles or an equivalent governing document.':slot.includes('address')?'Use a utility bill or bank statement issued within the last three months showing the owner’s name and address. Include the tenancy agreement if the bill is in the landlord’s name.':slot==='aml'?'Upload your anti-money laundering policy.':slot==='kyc'?'Upload your customer identity verification policy.':slot.startsWith('owner-id:')?'A clear, valid government-issued identity document.':optional?'Include this if it supports your application.':''
  return <section key={slot} className="verification-document">
   <div className="verification-document-heading"><h3>{label}</h3><span>{optional?'Optional':'Required'}</span></div>
   <p className="verification-document-help">{help}</p>
   <label className={'verification-upload'+(draggedSlot===slot?' is-dragging':'')} onDragOver={e=>{e.preventDefault();if(!busy)setDraggedSlot(slot)}} onDragLeave={()=>setDraggedSlot('')} onDrop={e=>{e.preventDefault();setDraggedSlot('');if(!busy)void upload(slot,e.dataTransfer.files[0])}}>
    <input aria-label={label} type="file" accept=".pdf,.png,.jpg,.jpeg" className="sr-only" onChange={e=>{void upload(slot,e.target.files?.[0]);e.target.value=''}}/>
    {doc?<FileCheck2 aria-hidden="true"/>:<Upload aria-hidden="true"/>}
    <span className="verification-upload-title">{doc?'Choose a replacement':'Choose a file or drop it here'}</span>
    <span className="verification-upload-format">PDF, JPG or PNG - Up to 5 MB</span>
   </label>
   {doc&&<div className="verification-uploaded"><Check aria-hidden="true"/><span>Uploaded</span><button type="button" onClick={()=>void download(doc)}>{doc.name}</button></div>}
  </section>
 }

 function ownerChange(index:number,patch:Partial<BusinessOwner>){changed({...application,owners:application.owners.map((o,i)=>i===index?{...o,...patch}:o)})}
 if(loading)return <div role="status" aria-label="Loading business verification" className="h-80 animate-pulse rounded-2xl bg-gray-100 dark:bg-white/5"/>
 if(!verification)return <div role="alert"><p className="text-sm text-red-600">{error}</p><button className="developer-primary mt-4" onClick={()=>void load()}>Try again</button></div>
 const issues=readonly?[]:verificationIssues(application,verification.documents)
 function go(index:number){
  setStep(index);setError('');setNotice('')
  window.requestAnimationFrame(()=>form.current?.scrollTo(0,0))
 }
 async function proceed(){
  if(!verification||busy||lock.current)return
  const next=issues.findIndex(Boolean)
  if(next!==-1&&next<=step){
   go(next);setError(issues[next]!)
   window.requestAnimationFrame(()=>form.current?.querySelector('[role=alert]')?.scrollIntoView({block:'center'}))
   return
  }
  if(step===3){setShowAgreement(true);return}
  if((dirty||savedStep<=step)&&!await save())return
  go(editing&&next===-1?3:step+1)
  setEditing(false)
 }
 const approved=verification.status==='approved'
 return <div className="verification-flow">
  <aside className="kyb-rail">
    <h1>Business verification</h1>
    <nav aria-label="Verification steps" className="kyb-steps">
      {stages.map(({title,hint,icon:Icon},i)=>{
        const complete=readonly||(i<savedStep&&!issues[i]&&!(dirty&&step===i))
        const content=<><span className="kyb-glyph"><Icon size={17}/></span>
          <span className="kyb-label">{title}{!readonly&&<small>{hint}</small>}</span>
          {complete&&<span className="kyb-done"><Check size={13} strokeWidth={2.5}/><span className="sr-only">Completed</span></span>}</>
        return readonly?<div className="kyb-stage" key={title}>{content}</div>:
         <button key={title} type="button" className="kyb-stage" disabled={busy||i>step&&(dirty||i>savedStep||issues.slice(0,i).some(Boolean))}
          onClick={()=>{setEditing(false);go(i)}} aria-current={step===i?'step':undefined}>{content}</button>
      })}
    </nav>
  </aside>
  {readonly?<section className="kyb-result" aria-labelledby="kyb-outcome">
    <div className="kyb-result-content">
    <div role="status">
      <span aria-hidden="true" className={approved?'kyb-icon approved':'kyb-icon pending'}>
        {approved?<VerifiedMark size={54} label="Business verified"/>:<Clock3 size={32}/>}
      </span>
      <h2 id="kyb-outcome">{approved?'Your business is verified':'Under review'}</h2>
      <p className="kyb-company">{application.companyName}</p>
      {!approved&&<p className="kyb-note">We aim to complete your review within 1–3 business days. If we need anything else, we’ll let you know here.</p>}
    </div>
    {!approved&&verification.submittedAt&&<p className="kyb-note">Submitted {new Date(verification.submittedAt).toLocaleDateString('en-GB',{day:'numeric',month:'long',year:'numeric'})}</p>}
    {acceptedAgreement&&<div className="mt-4 text-sm"><a className="underline underline-offset-4" download="Hash-PayLink-accepted-agreement.txt" href={'data:text/plain;charset=utf-8,'+encodeURIComponent(acceptedAgreement)}>Download accepted agreement</a></div>}
    {!changeArea&&<div><button className="developer-primary mt-6" disabled={busy} onClick={onDone}>Done</button></div>}
    {verification.feedback&&<p className="kyb-note" role="status">{verification.feedback}</p>}
    {(verification.changeRequest
      ? <p role="status" className="mt-6 text-sm">Request received for {verification.changeRequest.area.toLowerCase()}. {approved?'Your existing details remain verified while our team reviews it.':'Your application remains under review.'}</p>
      : changeArea ? <div className="mt-6 space-y-4">
        <label className="verification-field">What needs to change?
          <select className={input} disabled={busy} value={changeArea} onChange={e=>setChangeArea(e.target.value)}>
            <option>Business details</option><option>Company documents</option><option>Beneficial owners</option>
          </select>
        </label>
        <p className="text-sm leading-6 text-gray-500">{approved?'Sending a request keeps your approval active. If our team reopens verification, live payments will pause until approval.':'Your application stays under review until our team reopens it for changes.'}</p>
        <button type="button" className="developer-primary" disabled={busy} onClick={()=>void requestUpdate()}>Send request</button>
        <button type="button" className="ml-4 text-sm" disabled={busy} onClick={()=>setChangeArea('')}>Cancel</button>
      </div> : <button className="kyb-request" disabled={busy} onClick={()=>setChangeArea('Business details')}>Request changes</button>)}
    {!changeArea&&(!approved||verification.changeRequest)&&<button disabled={busy} className="kyb-request"  onClick={()=>void load()}>Check for updates</button>}
    {error&&<p role="alert" className="mt-5 text-sm text-red-600">{error}</p>}
    </div>
  </section>:
   <form ref={form} onSubmit={e=>{e.preventDefault();void proceed()}}>
    {verification.feedback&&verification.correctionArea&&<p className="kyb-note">{verification.correctionArea}</p>}
    {verification.feedback&&<h2 className="mb-2 font-semibold">{verification.status==='rejected'?'We couldn’t verify your business':'We need a few changes'}</h2>}
    {verification.feedback&&<p className="mb-5 rounded-xl bg-gray-50 p-4 text-sm leading-6 dark:bg-white/5">{verification.feedback}</p>}
    <fieldset disabled={busy} id="verification-step" className="verification-fields">
     {step===0&&<><div className="verification-section-heading"><h2>Business details</h2><p>Use the details on your registration documents. Fields marked * are required.</p></div><aside className="rounded-2xl border border-gray-200 p-5 text-sm leading-6 dark:border-white/10">
       <h3 className="font-semibold">Documents you’ll need</h3>
       <p className="mt-2 text-gray-500">Have these ready before you continue (PDF, JPG or PNG, up to 5 MB each).</p>
       <ul className="mt-2 list-disc space-y-1 pl-5">
        {businessDocumentSlots.filter(([slot])=>isRequiredBusinessDocument(slot)).map(([slot,label])=><li key={slot}>{label}</li>)}
       </ul>
       <p className="mt-3 text-gray-500">Each beneficial owner needs a government-issued ID and proof of residential address.</p>
       <p className="mt-2 text-gray-500">Optional documents include your AML policy, KYC policy and business license.</p>
      </aside><div className="verification-grid">{field('Legal company name',application.companyName,v=>changed({...application,companyName:v}))}{field('Trading name',application.tradingName,v=>changed({...application,tradingName:v}))}{field('Phone number',application.phone,v=>changed({...application,phone:v}),'tel')}{field('Website',application.website,v=>changed({...application,website:v}),'url')}{field('Registration number',application.registrationNumber,v=>changed({...application,registrationNumber:v}))}{country('Country of registration',application.country,v=>changed({...application,country:v}))}</div>{field('Registered business address',application.address,v=>changed({...application,address:v}))}<label className="verification-field">What does your business do?<span className="verification-required" aria-hidden="true"> *</span><textarea aria-label="What does your business do?" required value={application.description} maxLength={2000} onChange={e=>changed({...application,description:e.target.value})} className={input}/></label></>}
     {step===1&&<><div className="verification-section-heading"><h2>Documentation</h2><p>Upload clear copies with all pages and details visible.</p></div><div className="verification-documents">{businessDocumentSlots.filter(([slot])=>isRequiredBusinessDocument(slot)).map(([slot,label])=>documentField(slot,label))}<details className="verification-extras"><summary>Additional documents <span>Optional</span></summary><p>You can submit without these documents.</p>{businessDocumentSlots.filter(([slot])=>!isRequiredBusinessDocument(slot)).map(([slot,label])=>documentField(slot,label))}</details></div></>}
     {step===2&&<><div className="verification-section-heading"><h2>Beneficial owner information</h2><p>Add beneficial owners, directors and at least one person authorized to represent your business. Mark each role that applies.</p></div>{application.owners.map((o,index)=><section key={o.id} className="space-y-5 rounded-2xl border border-gray-200 p-4 dark:border-white/10 sm:p-6"><div className="flex items-center justify-between"><h2 className="font-semibold">Person {index+1}</h2><button type="button" className="min-h-11 text-xs text-red-600" onClick={()=>changed({...application,owners:application.owners.filter((_,i)=>i!==index)})}>Remove</button></div><div className="verification-grid">{field('Full name',o.fullName,v=>ownerChange(index,{fullName:v}))}{field('Date of birth',o.birthDate,v=>ownerChange(index,{birthDate:v}),'date')}{field('Ownership (%)',o.ownership,v=>ownerChange(index,{ownership:v}))}{country('ID issuing country',o.issuingCountry,v=>ownerChange(index,{issuingCountry:v}))}</div>{field('Residential address',o.address,v=>ownerChange(index,{address:v}))}<label className="flex items-start gap-3 text-sm"><input type="checkbox" checked={o.controlPerson} onChange={e=>ownerChange(index,{controlPerson:e.target.checked})}/>Authorized to act for this business</label><label className="flex items-start gap-3 text-sm"><input type="checkbox" checked={o.director===true} onChange={e=>ownerChange(index,{director:e.target.checked})}/>Director of this business</label><label className="verification-field">Is this person politically exposed, an immediate family member or a close associate of someone who is?<small className="block font-normal text-gray-500">This includes current and former senior public officials, judges and executives of state-owned companies.</small><select aria-label="Is this person a politically exposed person or a close associate?" required value={o.pep===null?'':String(o.pep)} onChange={e=>ownerChange(index,{pep:e.target.value===''?null:e.target.value==='true'})} className={input}><option value="">Choose an answer</option><option value="false">No</option><option value="true">Yes</option></select></label><div className="verification-grid"><label className="verification-field">Government ID type<select aria-label="Government ID type" required className={input} value={o.idType} onChange={e=>ownerChange(index,{idType:e.target.value})}><option value="">Choose ID type</option><option>Passport</option><option>National ID</option><option value="Driving licence">Driving licence</option><option>Residence permit</option></select></label>{field('ID number',o.idNumber,v=>ownerChange(index,{idNumber:v}))}{o.issuingCountry==='NG'&&<>{field('BVN (optional)',o.bvn,v=>ownerChange(index,{bvn:v}),'text',false)}{field('NIN (optional)',o.nin,v=>ownerChange(index,{nin:v}),'text',false)}</>}</div>{documentField('owner-id:'+o.id,'Government-issued ID')}{documentField('owner-address:'+o.id,'Proof of residential address')}</section>)}<button type="button" className="developer-primary" disabled={application.owners.length>=10} onClick={()=>changed({...application,owners:[...application.owners,emptyBusinessOwner()]})}>Add beneficial owner</button><p className="text-sm text-gray-500">Total ownership: {application.owners.reduce((sum,o)=>sum+(Number(o.ownership)||0),0)}%</p></>}
     {step===3&&<><ApplicationSummary app={application} record={verification} download={download} edit={index=>{setEditing(true);go(index)}}/>
      <label className="flex items-start gap-3 text-sm leading-6"><input type="checkbox" required checked={application.attested} onChange={e=>changed({...application,attested:e.target.checked},true)}/>I confirm that the information is accurate and I am authorized to submit it for this business.</label><p className="text-xs leading-5 text-gray-500">We aim to complete your review within 1–3 business days. Submission does not activate live payments.</p></>}
    </fieldset>
    {error&&<p role="alert" className="mt-5 text-sm text-red-600">{error}</p>}
    {notice&&<p role="status" className="mt-5 text-sm text-gray-500">{notice}</p>}
    <div className="verification-actions">{step>0&&<button type="button" disabled={busy} onClick={()=>{setEditing(false);go(step-1)}}>Back</button>}<button type="button" disabled={busy} aria-busy={savingAction==='draft'} onClick={()=>void save()} className="inline-flex min-h-11 items-center justify-center gap-2 px-3 text-sm font-medium">{savingAction==='draft'&&<span aria-hidden="true" className="h-4 w-4 shrink-0 animate-spin rounded-full border-2 border-current border-t-transparent"/>}{savingAction==='draft'?'Saving\u2026':'Save draft'}</button><button disabled={busy} aria-busy={savingAction==='submit'} className="developer-primary inline-flex items-center justify-center gap-2">{savingAction==='submit'&&<span aria-hidden="true" className="h-4 w-4 shrink-0 animate-spin rounded-full border-2 border-current border-t-transparent"/>}{savingAction==='submit'?'Submitting\u2026':step===3?'Review agreement':editing?'Return to review':'Continue'}</button></div>
   </form>}
   {showAgreement&&<AgreementDialog company={application.companyName} marketplace={marketplace} busy={busy} onCancel={()=>setShowAgreement(false)} onAccept={()=>void save(true)}/>}
 </div>
}
