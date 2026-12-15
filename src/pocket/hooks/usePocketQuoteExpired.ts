import {useEffect,useState} from 'react'
/** A local display timer only. Expiration never initiates a quote request. */
export default function usePocketQuoteExpired(expiresAt?:number){
 const [clock,setClock]=useState(Date.now())
 useEffect(()=>{setClock(Date.now());if(!expiresAt)return;const timer=setTimeout(()=>setClock(Date.now()),Math.max(0,expiresAt-Date.now()));return()=>clearTimeout(timer)},[expiresAt])
 return !!expiresAt&&expiresAt<=Math.max(clock,Date.now())
}
