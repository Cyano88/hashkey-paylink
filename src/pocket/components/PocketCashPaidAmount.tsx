import {useState} from 'react'
export function PocketCashPaidAmount({amount}:{amount:string}){
 const [failed,setFailed]=useState(false)
 return <span className="inline-flex items-center gap-1 align-middle tabular-nums">{!failed&&<img data-usdc-mark src="/brand/receipt-token-usdc.png" alt="" className="h-4 w-4 shrink-0 grayscale dark:invert" onError={()=>setFailed(true)}/>}<span className={failed?'':'sr-only'}>USDC </span>{amount}</span>
}
