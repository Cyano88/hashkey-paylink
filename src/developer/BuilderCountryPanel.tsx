import {useState} from 'react'
import type {BuilderProfile} from '../lib/builderProfiles'
import {BUILDER_COUNTRIES} from '../lib/builderCountries'

export default function BuilderCountryPanel({profile,busy,onSave}:{profile:BuilderProfile;busy:boolean;onSave:(country:string,fullName?:string)=>Promise<void>}){
 const [name,setName]=useState(profile.fullName||'')
 const [country,setCountry]=useState(profile.country||'')
 const [error,setError]=useState('')
 const [saving,setSaving]=useState(false)
 const field='mt-2 block min-h-12 w-full rounded-xl border border-gray-200 bg-transparent px-3 text-base dark:border-white/15'
 return <form aria-label="Personal details" className="space-y-6" onSubmit={async event=>{
   event.preventDefault()
   if(saving||busy||!country||name.trim().length<2)return
   setSaving(true);setError('')
   try{await onSave(country,name.trim())}catch(e){setError((e as Error).message)}finally{setSaving(false)}
 }}>
   <h1 className="text-2xl font-semibold">Personal verification</h1>
   <p className="text-sm leading-6 text-gray-500 dark:text-gray-400">Confirm your details to continue. We’ll check for an existing identity verification before asking you to scan an ID.</p>
   <label className="block text-sm font-medium">Full legal name
     <input required minLength={2} maxLength={100} autoComplete="name" disabled={busy||saving} value={name} onChange={e=>setName(e.target.value)} className={field}/>
   </label>
   <label className="block text-sm font-medium">Country of residence
     <select required value={country} disabled={busy||saving||Boolean(profile.country)} onChange={e=>setCountry(e.target.value)} className={field}>
       <option value="">Choose country</option>
       {BUILDER_COUNTRIES.map(c=><option key={c.code} value={c.code}>{c.name}</option>)}
     </select>
   </label>
   <p className="text-xs text-gray-500">Contact support if you need to change your country after continuing.</p>
   {error&&<p role="alert" className="text-sm text-red-600">{error}</p>}
   <button disabled={!country||name.trim().length<2||saving||busy} className="developer-primary w-full">{saving?'Saving...':'Continue'}</button>
 </form>
}
