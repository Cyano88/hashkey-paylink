// This checks the service egress only. The signed user-location policy still applies.
export function createOriginCheck(request:typeof fetch=fetch,clock=Date.now){
 let expires=0,blocked=true,pending:Promise<boolean>|undefined
 async function refresh(){
  let http=0,country='unknown',decision='unknown'
  try{
   const res=await request('https://polymarket.com/api/geoblock',{
    credentials:'omit',redirect:'error',cache:'no-store',signal:AbortSignal.timeout(3000)
   })
   http=res.status
   if(res.ok){
    const data=await res.json()
    if(typeof data?.country==='string'&&/^[A-Z]{2}$/.test(data.country))country=data.country
    if(typeof data?.blocked==='boolean'){
     blocked=data.blocked
     decision=blocked?'blocked':'allowed'
    }
   }
  }catch{/* No raw provider errors in logs. */}
  // A timeout or malformed response must not grant access or extend an expired allow.
  if(decision==='unknown')blocked=true
  expires=clock()+(decision==='unknown'?30000:300000)
  console.info('[pm-origin]',decision,'country='+country,'http='+http)
  return blocked
 }
 return function originBlocked(){
  if(clock()<expires)return Promise.resolve(blocked)
  return pending??=refresh().finally(()=>{pending=undefined})
 }
}
export const originBlocked=createOriginCheck()
