import {useEffect,useRef,useState} from 'react'

const firstName=(value:unknown)=>typeof value==='string'?value.trim().split(/\s+/)[0]:''

// Keep the resolved greeting across workspace changes, only for the current login.
export function useGreeting(owner:string|undefined,home:boolean,getToken:()=>Promise<string|null>){
  const tokenReader=useRef(getToken)
  useEffect(()=>{tokenReader.current=getToken},[getToken])
  const [profile,setProfile]=useState<{owner:string;name:string}>()
  const resolved=!!owner&&profile?.owner===owner
  useEffect(()=>{
    if(!owner){setProfile(undefined);return}
    let current=true
    const abort=new AbortController()
    const edited=(event:Event)=>{
      const name=(event as CustomEvent).detail?.name
      if(typeof name!=='string')return
      current=false
      abort.abort()
      setProfile({owner,name:firstName(name)})
    }
    window.addEventListener('developer-profile-updated',edited)
    if(home&&!resolved){
      void (async()=>{
        let name=''
        try{
          const token=await tokenReader.current()
          if(!current||!token)return
          const response=await fetch('/api/developer-projects?resource=profile',{
            headers:{authorization:'Bearer '+token},cache:'no-store',
            signal:AbortSignal.any([abort.signal,AbortSignal.timeout(15000)])
          })
          if(response.ok)name=firstName((await response.json()).profile?.name)
        }catch{/* A failed lookup can use the neutral greeting. */}
        finally{if(current)setProfile({owner,name})}
      })()
    }
    return()=>{current=false;abort.abort();window.removeEventListener('developer-profile-updated',edited)}
  },[owner,home,resolved])
  return resolved?profile?.name:undefined
}
