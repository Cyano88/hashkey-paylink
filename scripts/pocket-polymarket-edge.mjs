// Same-origin Cloudflare Worker. Route only pocket.hashpaylink.com/api/circle-solana-email.
// Never read or log request bodies. Never use client-supplied IP or location headers.
export async function marketRequest(request,env){
 const url=new URL(request.url),headers=new Headers(request.headers)
 for(const field of ['country','region','time','proof'])headers.delete('x-pocket-pm-'+field)
 const country=request.cf?.country,region=request.cf?.regionCode??''
 const auth=headers.get('authorization'),secret=env.POCKET_PM_EDGE_SECRET
 if(request.method==='POST'&&url.href==='https://pocket.hashpaylink.com/api/circle-solana-email'&&
    auth&&typeof secret==='string'&&secret.length>=32&&typeof country==='string'&&/^[A-Z]{2}$/.test(country)&&
    typeof region==='string'&&/^[A-Z0-9]{0,3}$/.test(region)){
  const stamp=String(Date.now())
  const data=['pm-location-v1',request.method,url.pathname,country,region,stamp,auth].join('\n')
  const encode=s=>new TextEncoder().encode(s)
  const key=await crypto.subtle.importKey('raw',encode(secret),{name:'HMAC',hash:'SHA-256'},false,['sign'])
  const bytes=await crypto.subtle.sign('HMAC',key,encode(data))
  headers.set('x-pocket-pm-country',country)
  if(region)headers.set('x-pocket-pm-region',region)
  headers.set('x-pocket-pm-time',stamp)
  headers.set('x-pocket-pm-proof',Array.from(new Uint8Array(bytes),b=>b.toString(16).padStart(2,'0')).join(''))
 }
 return new Request(request,{headers,redirect:'manual'})
}
export default {async fetch(request,env){return fetch(await marketRequest(request,env))}}
