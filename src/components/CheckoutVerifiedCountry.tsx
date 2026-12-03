import {useEffect,useRef,useState} from 'react'
import {CheckBadgeIcon} from '@heroicons/react/24/solid'

const names={NG:'Nigeria',UG:'Uganda'} as const
type Country=keyof typeof names

export default function CheckoutVerifiedCountry({getAccessToken}:{getAccessToken:()=>Promise<string|null>}){
  const [country,setCountry]=useState<Country|null>(null)
  const tokenReader=useRef(getAccessToken)
  tokenReader.current=getAccessToken
  useEffect(()=>{
    const controller=new AbortController()
    async function readCountry(){
      const token=await tokenReader.current()
      if(!token||controller.signal.aborted)return
      const response=await fetch('/api/pocket/kyc',{method:'POST',cache:'no-store',headers:{'Content-Type':'application/json',Authorization:'Bearer '+token},body:JSON.stringify({action:'verified_country'}),signal:controller.signal})
      if(!response.ok)return
      const data=await response.json()
      if(data.ok&&!controller.signal.aborted&&(data.country==='NG'||data.country==='UG'))setCountry(data.country)
    }
    void readCountry().catch(()=>{})
    return ()=>controller.abort()
  },[])
  if(!country)return null
  return <span className="mt-2 inline-flex items-center gap-1.5 rounded-full bg-gray-100 px-2.5 py-1 text-xs font-medium text-gray-700 dark:bg-white/10 dark:text-gray-200">
    <img src={'/brand/countries/'+country.toLowerCase()+'.svg'} alt="" width="16" height="12" className="rounded-sm"/>
    {names[country]}<CheckBadgeIcon aria-hidden="true" className="h-3.5 w-3.5 text-green-600 dark:text-green-400"/>Verified
  </span>
}
