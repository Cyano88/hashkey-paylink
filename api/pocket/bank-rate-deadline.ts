// Bound both response headers and body even when a transport ignores abort.
// Keep cache writes outside this race so late responses cannot replace a newer quote.
export async function bankRateDeadline<T>(ms:number, read:(signal:AbortSignal)=>Promise<T>):Promise<T> {
  const controller=new AbortController()
  let timer:ReturnType<typeof setTimeout> | undefined
  const expiry=new Promise<never>((_,reject)=>{
    timer=setTimeout(()=>{
      reject(Object.assign(new Error('Bank rates are unavailable. Try again shortly.'),{status:503,code:'BANK_RATE_TIMEOUT'}))
      controller.abort()
    },ms)
  })
  try { return await Promise.race([expiry,read(controller.signal)]) }
  finally { clearTimeout(timer) }
}
