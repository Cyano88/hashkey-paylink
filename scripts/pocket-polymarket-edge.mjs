// Standalone Worker. Accept only an opaque digest. No credentials, RPC or origin forwarding.
export default {async fetch(request,env){
 const headers={'Access-Control-Allow-Origin':'*','Cache-Control':'no-store'}
 const reject=status=>new Response(null,{status,headers})
 if(new URL(request.url).pathname!=='/v1/location'||request.method!=='POST')return reject(404)
 if(request.headers.get('content-length')!=='64')return reject(400)
 const country=request.cf?.country,region=request.cf?.regionCode??'',secret=env.POCKET_PM_EDGE_SECRET
 if(typeof secret!=='string'||secret.length<32||typeof country!=='string'||!/^[A-Z]{2}$/.test(country)||
    typeof region!=='string'||!/^[A-Z0-9]{0,3}$/.test(region))return reject(503)
 const digest=await request.text()
 if(!/^[a-f0-9]{64}$/.test(digest))return reject(400)
 const stamp=String(Date.now())
 const encode=s=>new TextEncoder().encode(s)
 const key=await crypto.subtle.importKey('raw',encode(secret),{name:'HMAC',hash:'SHA-256'},false,['sign'])
 const bytes=await crypto.subtle.sign('HMAC',key,encode(['pm-location-v2',country,region,stamp,digest].join('\n')))
 const proof=Array.from(new Uint8Array(bytes),b=>b.toString(16).padStart(2,'0')).join('')
 return Response.json({country,region,stamp,proof},{headers})
}}
