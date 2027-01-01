import {useRef} from 'react'
const retained=new Map<string,unknown>()
/** Display only, scoped to owner + wallet + asset/network/currency. Retain
 * across route remounts in this session, never use for Max or execution. */
export default function usePocketLastKnownValue<T>(scope:string,value:T|null|undefined):T|null{
 const cached=()=>retained.has(scope)?retained.get(scope) as T:null
 const saved=useRef<{scope:string;value:T|null}>({scope,value:value??cached()})
 if(saved.current.scope!==scope)saved.current={scope,value:cached()}
 if(value!==null&&value!==undefined){
  saved.current.value=value
  retained.delete(scope);retained.set(scope,value)
  if(retained.size>128)retained.delete(retained.keys().next().value!)
 }
 return value??saved.current.value
}
