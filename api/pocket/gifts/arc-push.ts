import {createHash} from 'node:crypto'

type Device={token:string;ownerId:string}
type Result={ok:boolean;token:string;body:string}
export function deviceDelivery(key:string,token:string){
 return key+':device:'+createHash('sha256').update(token).digest('hex')
}
export async function deliverGiftDevices<T extends Device>(key:string,devices:T[],delivered:Record<string,number>,send:(device:T)=>Promise<Result>){
 const pending=devices.filter(d=>!delivered[deviceDelivery(key,d.token)])
 const results=await Promise.all(pending.map(async d=>{
   try{return await send(d)}catch{return {ok:false,token:d.token,body:''}}
 }))
 return {results,complete:devices.length>0&&results.every(r=>r.ok)}
}
