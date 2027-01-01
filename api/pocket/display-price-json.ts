// Bound both connection and body reads. Even an upstream that ignores abort
// must release the shared price batch. Late responses cannot mutate the cache.
export async function displayPriceJson(fetcher:typeof fetch,url:string,init:RequestInit,ms:number){
 const controller=new AbortController()
 let timer:ReturnType<typeof setTimeout>|undefined
 const deadline=new Promise<never>((_,reject)=>{
  timer=setTimeout(()=>{
   reject(new Error('Display price timed out'))
   controller.abort()
  },ms)
 })
 try{
  const read=async()=>{
   const response=await fetcher(url,{...init,signal:controller.signal,redirect:'error'})
   if(!response.ok){controller.abort();return null}
   return response.json()
  }
  return await Promise.race([read(),deadline])
 }finally{clearTimeout(timer)}
}
