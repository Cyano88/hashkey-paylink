// Cloudflare Worker, same-origin routes for Pocket stock trades only.
// Bind POCKET_STOCK_EDGE_SECRET as a secret on the Worker and origin.
export async function stockRequest(request,env){
 const headers=new Headers(request.headers)
 for(const name of ['region','time','proof'])headers.delete('x-pocket-stock-'+name)
 const country=request.cf?.country
 const path=new URL(request.url).pathname
 const secret=env.POCKET_STOCK_EDGE_SECRET
 if(request.method==='POST'&&/^\/api\/pocket\/(stocks\/base\/(buy-preview|cash-buy|sell-preview|order)|xstocks\/swap)\/?$/i.test(path)
    &&typeof country==='string'&&/^[A-Z]{2}$/.test(country)&&secret?.length>=32){
  const stamp=String(Date.now())
  const data=[request.method,path,country,stamp,headers.get('authorization')||''].join('\n')
  const encode=s=>new TextEncoder().encode(s)
  const key=await crypto.subtle.importKey('raw',encode(secret),{name:'HMAC',hash:'SHA-256'},false,['sign'])
  const bytes=await crypto.subtle.sign('HMAC',key,encode(data))
  headers.set('x-pocket-stock-region',country)
  headers.set('x-pocket-stock-time',stamp)
  headers.set('x-pocket-stock-proof',Array.from(new Uint8Array(bytes),b=>b.toString(16).padStart(2,'0')).join(''))
 }
 return new Request(request,{headers,redirect:'manual'})
}
export default {async fetch(request,env){return fetch(await stockRequest(request,env))}}
