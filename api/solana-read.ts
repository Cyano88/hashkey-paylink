import {observeProvider} from './pocket/provider-usage.js'
import { recordPocketRpcRead } from './pocket/rpc-usage.js'
const PUBLIC_RPC = 'https://api.mainnet-beta.solana.com'
const METHODS = new Set(['getAccountInfo', 'getTokenAccountBalance', 'getSignaturesForAddress', 'getTransaction', 'getGenesisHash','getSlot'])
export class SolanaReadError extends Error {
  constructor(public reason: 'quota' | 'configuration' | 'network' | 'rpc' | 'capacity' | 'scope', public code = -32004, public diagnostic: string | number = reason) {
    super('Solana read temporarily unavailable.')
  }
}

/** Server-owned read transport. Never used for signing, submission or settlement verification. */
export function createSolanaReadFetch(fetcher: typeof fetch = fetch, now = Date.now, endpoint = () => process.env.SOLANA_RPC_URL?.trim() || PUBLIC_RPC): typeof fetch {
  let cooldownUntil = 0, unavailableUntil = 0, active = 0, windowStart = now(), used = 0
  // Keep compatibility state local to transaction history. Other RPCs retain their normal routing.
  let singleUntil=0, singleEndpoint='', pauseHistoryUntil=0
  const logAfter={batch:0,single:0}
  function diagnose(kind:'batch'|'single',error:SolanaReadError){
    if(now()<logAfter[kind])return
    logAfter[kind]=now()+60_000
    console.warn('[solana-read] history', {kind,reason:error.reason,detail:error.diagnostic})
  }
  async function upstream(url: string, init: RequestInit, cost: number) {
    init.signal?.throwIfAborted()
    if (now() - windowStart >= 60_000) { windowStart = now(); used = 0 }
    if (used + cost > 120) throw new SolanaReadError('capacity', -32005)
    used += cost
    const raw=JSON.parse(String(init.body)), items=Array.isArray(raw)?raw:[raw]
    const history=items.every((item:any)=>item.method==='getTransaction')
    return observeProvider({endpoint:url,network:'solana',operation:Array.isArray(raw)?'batch':items[0].method,count:items.length},async()=>{
    for(const item of items)recordPocketRpcRead('solana-read','solana',item.method)
    let response: Response
    try {
      response = await fetcher(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: init.body,
        signal: init.signal ? AbortSignal.any([init.signal, AbortSignal.timeout(8_000)]) : AbortSignal.timeout(8_000), redirect: 'error' })
    } catch { init.signal?.throwIfAborted(); throw new SolanaReadError('network') }
    if (!response.ok) {
      await response.body?.cancel()
      throw new SolanaReadError(response.status === 429 ? 'quota' : response.status >= 500 ? 'network' : 'configuration', response.status === 429 || response.status >= 500 ? -32004 : -32003)
    }
    const reader = response.body?.getReader()
    if (!reader) throw new SolanaReadError('network')
    const chunks: Uint8Array[] = []; let size = 0
    try {
      while (true) {
        const { done, value } = await reader.read(); if (done) break
        size += value.byteLength
        if (size > 2_097_152) { await reader.cancel(); throw new SolanaReadError('rpc', -32003,'size') }
        chunks.push(value)
      }
    } catch (error) { init.signal?.throwIfAborted(); if (error instanceof SolanaReadError) throw error; throw new SolanaReadError('network') }
    const text = Buffer.concat(chunks).toString('utf8')
    let data: any
    try { data = JSON.parse(text) } catch { throw new SolanaReadError('rpc', -32003,'json') }
    const results = Array.isArray(data) ? data : [data]
    for (const item of results) {
      if (item?.error) {
        const quota = /quota|rate.limit|compute units|capacity|throughput/i.test(String(item.error.message)) || item.error.code === 429
        throw new SolanaReadError(quota ? 'quota' : 'rpc', quota ? -32004 : -32003, Number.isSafeInteger(item.error.code)?item.error.code:'provider')
      }
      if (!item || !Object.hasOwn(item, 'result')) throw new SolanaReadError('rpc', -32003)
    }
    if (history) {
      // JSON-RPC batch replies are unordered. Match both id and signature before caching.
      const byId=new Map(results.map((entry:any)=>[entry.id,entry]))
      if(results.length!==items.length||byId.size!==items.length)throw new SolanaReadError('rpc',-32003)
      const ordered=items.map((item:any)=>{
        const entry:any=byId.get(item.id)
        if(!entry||entry.result!==null&&entry.result?.transaction?.signatures?.[0]!==item.params?.[0])
          throw new SolanaReadError('rpc',-32003,'identity')
        return entry
      })
      return Response.json(Array.isArray(raw)?ordered:ordered[0])
    }
    return new Response(text, { status: 200, headers: { 'content-type': 'application/json' } })
    })
  }
  async function transactions(url:string,init:RequestInit,items:any[]) {
    if(pauseHistoryUntil>now())throw new SolanaReadError('rpc',-32003)
    if(items.some(item=>(!item.id&&item.id!==0)||typeof item.params?.[0]!=='string'||!item.params[0])||new Set(items.map(item=>item.id)).size!==items.length)throw new SolanaReadError('scope',-32602)
    if(items.length>1&&(singleEndpoint!==url||singleUntil<=now())){
      try { return await upstream(url,init,items.length) }
      catch(error){
        if(!(error instanceof SolanaReadError)||error.reason!=='rpc')throw error
        init.signal?.throwIfAborted()
        diagnose('batch',error)
        // Probe one ordinary request before attempting the rest. Every read counts.
      }
    }
    const rows=[]
    let size=2
    for(const item of items){
      try{
        const response=await upstream(url,{...init,body:JSON.stringify(item)},1)
        const text=await response.text()
        size+=Buffer.byteLength(text)+1
        if(size>2_097_152)throw new SolanaReadError('rpc',-32003)
        rows.push(text)
      }catch(error){
        if(error instanceof SolanaReadError&&error.reason==='rpc'){diagnose('single',error);pauseHistoryUntil=now()+15_000}
        throw error
      }
    }
    if(items.length>1&&(singleEndpoint!==url||singleUntil<=now())){
      singleEndpoint=url
      singleUntil=now()+60_000
    }
    return new Response('['+rows.join(',')+']',{headers:{'content-type':'application/json'}})
  }
  return async (_input, init: RequestInit = {}) => {
    init.signal?.throwIfAborted()
    let payload: any
    try { if (typeof init.body !== 'string' || init.body.length > 65_536) throw Error(); payload = JSON.parse(init.body) } catch { throw new SolanaReadError('scope', -32602) }
    const batch = Array.isArray(payload) ? payload : [payload]
    if (!batch.length || batch.length > 20 || batch.some(item => !item || item.jsonrpc !== '2.0' || !METHODS.has(item.method))) throw new SolanaReadError('scope', -32601)
    if (active >= 8 || unavailableUntil > now()) throw new SolanaReadError('capacity', -32005)
    active++
    try {
      const configured = endpoint(), primary = cooldownUntil > now() ? PUBLIC_RPC : configured
      const history=Array.isArray(payload)&&batch.every(item=>item.method==='getTransaction')
      if(history) init={...init,signal:init.signal?AbortSignal.any([init.signal,AbortSignal.timeout(8000)]):AbortSignal.timeout(8000)}
      const read=(url:string)=>history?transactions(url,init,batch):upstream(url,init,batch.length)
      try { return await read(primary) }
      catch (error) {
        init.signal?.throwIfAborted()
        if (!(error instanceof SolanaReadError) || error.code !== -32004) throw error
        if (primary === PUBLIC_RPC) { unavailableUntil = now() + 15_000; throw error }
        cooldownUntil = now() + 60_000
        console.warn('[solana-read] provider cooldown', { reason: error.reason })
        try { return await read(PUBLIC_RPC) }
        catch (fallbackError) { init.signal?.throwIfAborted(); unavailableUntil = now() + 15_000; throw fallbackError }
      }
    } finally { active-- }
  }
}
export const solanaReadFetch = createSolanaReadFetch()
