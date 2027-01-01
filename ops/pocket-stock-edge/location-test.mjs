const denied=new Set(['US','AS','GU','MP','PR','UM','VI','KP','IR','MM']);
const regions=new Intl.DisplayNames(['en'],{type:'region',fallback:'none'});
export default {
  async fetch(request,env) {
    const headers={'Cache-Control':'private, no-store','Referrer-Policy':'no-referrer','X-Content-Type-Options':'nosniff','Content-Security-Policy':"default-src 'none'; frame-ancestors 'none'"};
    const url=new URL(request.url);
    const reply=(data,status=200)=>Response.json({testOnly:true,...data},{status,headers});
    if(url.pathname==='/v1/location'&&!url.search&&!['cookie','authorization','x-pocket-payment-approval'].some(k=>request.headers.has(k)))return attest(request,env,headers)
    if(request.method!=='GET')return reply({error:'GET only'},405);
    if(url.pathname!=='/')return reply({error:'Unknown path'},404);
    if(url.search||request.headers.has('authorization')||request.headers.has('cookie'))return reply({error:'Use a plain request'},400);
    const country=request.cf?.country;
    if(!known(country))return reply({location:'unknown'},503);
    return reply({country,location:denied.has(country)?'restricted':'pass'});
  }
};
const origins=new Set(['https://app.hashpaylink.com','https://pocket.hashpaylink.com'])
async function attest(request,env,headers){
 const origin=request.headers.get('origin')
 const reply=(state,status)=>Response.json({state},{status,headers})
 if(!origins.has(origin))return reply('invalid',403)
 headers['Access-Control-Allow-Origin']=origin
 headers.Vary='Origin'
 if(request.method==='OPTIONS')return new Response(null,{status:204,headers:{...headers,
   'Access-Control-Allow-Methods':'POST','Access-Control-Allow-Headers':'content-type,cache-control,pragma'}})
 if(request.method!=='POST')return reply('invalid',405)
 if(request.headers.get('content-length')!=='64'||request.headers.get('content-type')?.split(';')[0]!=='text/plain')
  return reply('invalid',400)
 const digest=await request.text()
 if(!/^[a-f0-9]{64}$/.test(digest))return reply('invalid',400)
 const country=request.cf?.country,ip=request.headers.get('cf-connecting-ip')
 const secret=env?.POCKET_STOCK_LOCATION_V1
 if(!/^[a-f0-9]{64}$/.test(secret||'')||!ip||!known(country))return reply('location-unavailable',503)
 const issuedAt=Date.now(),enc=new TextEncoder()
 const key=await crypto.subtle.importKey('raw',enc.encode(secret),{name:'HMAC',hash:'SHA-256'},false,['sign'])
 const payload=JSON.stringify(['pocket-stock-location-v1',digest,country,issuedAt,ip])
 const mac=await crypto.subtle.sign('HMAC',key,enc.encode(payload))
 const signature=Array.from(new Uint8Array(mac),n=>n.toString(16).padStart(2,'0')).join('')
 return Response.json({country,issuedAt,signature},{headers})
}
function known(country){
 return typeof country==='string'&&/^[A-Z]{2}$/.test(country)&&!['XX','ZZ','EU','UN','EZ','XA','XB','QO'].includes(country)&&!!regions.of(country)
}
