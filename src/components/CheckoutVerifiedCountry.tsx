import {useEffect,useRef,useState} from 'react'
import {CheckBadgeIcon} from '@heroicons/react/24/solid'

const names={NG:'Nigeria',UG:'Uganda'} as const
type Country=keyof typeof names

export default function CheckoutVerifiedCountry({getAccessToken,payerEmail}:{payerEmail?:string;getAccessToken:()=>Promise<string|null>}){
  const [identity,setIdentity]=useState<{country:Country|null;name:string}>({country:null,name:''})
  const showPayer=payerEmail!==undefined
  const {country,name}=identity
  const tokenReader=useRef(getAccessToken)
  tokenReader.current=getAccessToken
  useEffect(()=>{
    const controller=new AbortController()
    async function readCountry(){
      const token=await tokenReader.current()
      if(!token||controller.signal.aborted)return
      const response=await fetch('/api/pocket/kyc',{method:'POST',cache:'no-store',headers:{'Content-Type':'application/json',Authorization:'Bearer '+token},body:JSON.stringify({action:showPayer?'checkout_payer':'verified_country'}),signal:controller.signal})
      if(!response.ok)return
      const data=await response.json()
      if(data.ok&&!controller.signal.aborted)setIdentity({country:data.country==='NG'||data.country==='UG'?data.country:null,name:typeof data.name==='string'?data.name.trim():''})
    }
    void readCountry().catch(()=>{})
    return ()=>controller.abort()
  },[showPayer])
  const pill=country&&<span className="mt-2 inline-flex items-center gap-1.5 rounded-full bg-gray-100 px-2.5 py-1 text-xs font-medium text-gray-700 dark:bg-white/10 dark:text-gray-200">
    <img src={'/brand/countries/'+country.toLowerCase()+'.svg'} alt="" width="16" height="12" className="rounded-sm"/>
    <span>{names[country]}</span>{' '}<span className="inline-flex items-center gap-1"><CheckBadgeIcon aria-hidden="true" className="h-3.5 w-3.5 text-green-600 dark:text-green-400"/>Verified</span>
  </span>
  if(!showPayer)return pill
  return <div className="min-w-0">
    {(name||payerEmail)&&<p className="text-xs text-gray-500 dark:text-gray-400">Paying as</p>}
    <p className="mt-1 break-words text-sm font-semibold [overflow-wrap:anywhere]">{name||payerEmail}</p>
    {pill}
  </div>
}
