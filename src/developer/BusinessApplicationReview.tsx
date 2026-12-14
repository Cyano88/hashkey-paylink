import {useEffect,useRef} from 'react'
import {X} from 'lucide-react'
import {verificationDocumentLabel,type BusinessApplication,type BusinessVerification} from './verificationTypes'
import {businessAgreement,businessClauses,agreementVersion,termsUrl,privacyUrl} from './businessAgreement'

export function AgreementDialog({company,marketplace,onCancel,onAccept,busy}:{company:string;marketplace:boolean;onCancel:()=>void;onAccept:()=>void;busy:boolean}){
 const ref=useRef<HTMLDialogElement>(null)
 useEffect(()=>{
  const el=ref.current!
  el.showModal()
  return ()=>el.close()
 },[])
 const text=businessAgreement(company,marketplace)
 return <dialog ref={ref} className="kyb-agreement" aria-labelledby="kyb-title" onCancel={e=>{e.preventDefault();e.stopPropagation();if(!busy)onCancel()}}>
  <header><h2 id="kyb-title">Hash PayLink Business Agreement</h2>
   <button type="button" aria-label="Close agreement" disabled={busy} onClick={onCancel}><X size={19}/></button>
  </header>
  <div className="kyb-contract" tabIndex={0} role="region" aria-label="Agreement text">
   <p>Version {agreementVersion} · {marketplace?'Includes marketplace payments':'Direct merchant services'}</p>
   <p>Hash Technologies Limited (RC 9864431) and <strong>{company.trim()}</strong></p>
   <p><a href="https://docs.hashpaylink.com/docs/business-agreement" target="_blank" rel="noopener noreferrer">Read in Docs</a></p>
   {businessClauses.map(([title,body],i)=><section key={title}><h3>{i+1}. {title}</h3><p>{body}</p></section>)}
   <p><a href={termsUrl} target="_blank" rel="noopener noreferrer">Terms of Service</a> · <a href={privacyUrl} target="_blank" rel="noopener noreferrer">Privacy Policy</a></p>
  </div>
  <footer>
   <a href={'data:text/plain;charset=utf-8,'+encodeURIComponent(text)} download={'Hash-PayLink-Agreement-'+agreementVersion+'.txt'}>Download agreement</a>
   <p>By selecting “Accept &amp; submit”, you agree to these terms on behalf of {company.trim()} and submit this application for review.</p>
   <button type="button" className="developer-primary" disabled={busy} aria-busy={busy} onClick={onAccept}>{busy?<><span aria-hidden="true" className="inline-block h-4 w-4 animate-spin rounded-full border-2 border-current border-t-transparent"/> Submitting…</>:'Accept & submit'}</button>
  </footer>
 </dialog>
}

export function ApplicationSummary({app,record,edit,download}:{app:BusinessApplication;record:BusinessVerification;edit:(i:number)=>void;download:(d:BusinessVerification['documents'][number])=>void}){
 const heading=(label:string,index:number)=><header><h3>{label}</h3><button type="button" aria-label={'Edit '+label.toLowerCase()} onClick={()=>edit(index)}>Edit</button></header>
 const docs=record.documents.filter(d=>!d.slot.startsWith('owner-')||app.owners.some(o=>d.slot==='owner-id:'+o.id||d.slot==='owner-address:'+o.id))
 const files=(id?:string)=>docs.filter(d=>id?d.slot==='owner-id:'+id||d.slot==='owner-address:'+id:!d.slot.startsWith('owner-')).map(d=><div key={d.id}><dt>{verificationDocumentLabel(d.slot)}</dt><dd><button type="button" onClick={()=>download(d)}>{d.name}</button></dd></div>)
 return <>
  <div className="verification-section-heading"><h2>Review and submit</h2><p>Check your details and documents before submitting.</p></div>
  <section className="kyb-summary">{heading('Business details',0)}
   <dl>{[['Company',app.companyName],['Trading name',app.tradingName],['Registration',app.registrationNumber+' · '+app.country],['Phone',app.phone],['Website',app.website],['Registered address',app.address],['Business activity',app.description]].map(([key,value])=><div key={key}><dt>{key}</dt><dd>{value}</dd></div>)}</dl>
  </section>
  <section className="kyb-summary">{heading('Uploaded documentation',1)}<dl>{files()}</dl></section>
  <section className="kyb-summary">{heading('Beneficial owners',2)}
   {app.owners.map(o=><dl key={o.id}>
    <div><dt>{o.fullName}</dt><dd>{o.ownership}% ownership{o.director?' · Director':''}{o.controlPerson?' · Authorized representative':''}</dd></div>
    <div><dt>Residential address</dt><dd>{o.address}</dd></div>
    <div><dt>Political exposure</dt><dd>{o.pep?'Yes':'No'}</dd></div>
    <div><dt>{o.idType} · {o.issuingCountry}</dt><dd>•••• {o.idNumber.length>4?o.idNumber.slice(-4):''}</dd></div>
    {files(o.id)}
   </dl>)}
  </section>
 </>
}