import {randomBytes,createHash} from 'node:crypto'
import {mcpAuthRouter} from '@modelcontextprotocol/sdk/server/auth/router.js'
import {InvalidGrantError,InvalidClientMetadataError,InvalidScopeError,InvalidTargetError} from '@modelcontextprotocol/sdk/server/auth/errors.js'
import {StreamableHTTPServerTransport} from '@modelcontextprotocol/sdk/server/streamableHttp.js'
import {sandboxTools,SandboxError} from './tools.mjs'

const origin='https://developer.hashpaylink.com'
const resource=new URL('/api/mcp',origin)
const random=()=>randomBytes(32).toString('hex')
const digest=v=>createHash('sha256').update(v).digest('hex')
const prefix='hashpaylink:mcp:v1:'
const grantKey=id=>prefix+'grant:'+id
const epochKey=owner=>prefix+'disconnect:'+digest(owner)
const minute=60000
const valid=g=>g&&g.until>Date.now()
function requireGrant(condition){
 if(!condition)throw new InvalidGrantError('Connection expired. Reconnect your agent.')
}
function checkScope(scopes,target){
 if(scopes?.some(s=>s!=='sandbox'))throw new InvalidScopeError('Only sandbox is supported.')
 if(target&&target.href!==resource.href)throw new InvalidTargetError('Wrong resource.')
}
function callback(value){
 try{
  const u=new URL(value)
  return value.length<512&&u.protocol==='http:'&&['127.0.0.1','localhost','[::1]'].includes(u.hostname)&&
   !!u.port&&!u.username&&!u.password&&!u.hash&&!u.search&&!value.includes('\\')
 }catch{return false}
}
function parse(token){
 requireGrant(typeof token==='string'&&/^[0-9a-f]{64}\.[0-9a-f]{64}$/.test(token))
 return token.split('.')[0]
}
export function mountHosted(app,{read,listGrants,mutate,verify,profiles,handler,assets,limit}){
 function issue(id,g){
  const access=id+'.'+random(),refresh=id+'.'+random()
  const ttl=Math.min(3600,Math.floor((g.until-Date.now())/1000))
  requireGrant(ttl>0)
  return {record:{...g,access:digest(access),expires:Date.now()+ttl*1000,refresh:digest(refresh)},
   tokens:{access_token:access,refresh_token:refresh,token_type:'Bearer',scope:'sandbox',expires_in:ttl}}
 }
 async function active(token,kind){
  const id=parse(token),g=await read(grantKey(id))
  requireGrant(valid(g)&&g[kind]===digest(token)&&(kind!=='access'||g.expires>Date.now()))
  requireGrant((await read(epochKey(g.owner))??null)===g.epoch)
  return g
 }
 async function sandboxProfiles(owner){
  return (await profiles(owner)).filter(p=>p.id==='personal'||(
   p.type==='business'&&!p.needsSetup&&typeof p.name==='string'&&p.name.trim()&&p.name.trim()!=='Business profile not set'
  )).map(({id,name})=>({id,name}))
 }
 const provider={
  clientsStore:{
   async registerClient(client){
    if(client.token_endpoint_auth_method!=='none'||!client.redirect_uris?.length||client.redirect_uris.length>5||
      !client.redirect_uris.every(callback))throw new InvalidClientMetadataError('Use a public client with a loopback callback.')
    const id=random()
    const record={client_id:id,client_name:(client.client_name||'Local agent').slice(0,80),
     client_id_issued_at:client.client_id_issued_at,token_endpoint_auth_method:'none',
     redirect_uris:client.redirect_uris,grant_types:['authorization_code','refresh_token'],response_types:['code'],scope:'sandbox'}
    await mutate(prefix+'client:'+id,()=>record)
    return record
   },
   async getClient(id){if(/^[a-f0-9]{64}$/.test(id))return read(prefix+'client:'+id)}
  },
  async authorize(client,p,res){
   checkScope(p.scopes,p.resource)
   requireGrant(client.redirect_uris.includes(p.redirectUri)&&/^[\w-]{43}$/.test(p.codeChallenge)&&
     typeof p.state==='string'&&p.state.length>0&&p.state.length<2049)
   const id=random()
   await mutate(grantKey(id),()=>({client:client.client_id,name:client.client_name,redirect:p.redirectUri,
    state:p.state,challenge:p.codeChallenge,until:Date.now()+10*minute}))
   res.redirect(origin+'/mcp/authorize?id='+id)
  },
  async challengeForAuthorizationCode(client,code){
   const g=await read(grantKey(parse(code)))
   requireGrant(valid(g)&&g.client===client.client_id&&g.code===digest(code))
   return g.challenge
  },
  async exchangeAuthorizationCode(client,code,verifier,redirect,target){
   checkScope([],target)
   const id=parse(code)
   let issued
   await mutate(grantKey(id),g=>{
    requireGrant(valid(g)&&g.client===client.client_id&&g.code===digest(code)&&redirect===g.redirect)
    issued=issue(id,{owner:g.owner,profile:g.profile,client:g.client,epoch:g.epoch,until:Date.now()+30*24*60*minute})
    return issued.record
   })
   return issued.tokens
  },
  async exchangeRefreshToken(client,token,scopes,target){
   checkScope(scopes,target)
   await active(token,'refresh')
   const id=parse(token)
   let issued
   await mutate(grantKey(id),g=>{
    requireGrant(valid(g)&&g.client===client.client_id&&g.refresh===digest(token))
    issued=issue(id,g)
    return issued.record
   })
   return issued.tokens
  },
  async verifyAccessToken(token){
   const g=await active(token,'access')
   return {token,clientId:g.client,scopes:['sandbox'],resource,expiresAt:Math.floor(g.expires/1000),extra:{owner:g.owner,profile:g.profile}}
  }
 }
 const auth=mcpAuthRouter({provider,issuerUrl:new URL(origin),resourceServerUrl:resource,scopesSupported:['sandbox'],resourceName:'Hash PayLink Sandbox'})
 const routes=new Set(['/authorize','/register','/token','/.well-known/oauth-authorization-server','/.well-known/oauth-protected-resource/api/mcp'])
 app.use((req,res,next)=>routes.has(req.path)&&req.hostname===resource.hostname?auth(req,res,next):next())
 app.post('/api/mcp/consent',limit,async(req,res)=>{
  res.set('Cache-Control','no-store')
  try{
   if(req.headers.origin&&req.headers.origin!==origin)return res.sendStatus(403)
   const {userId:owner}=await verify(req)
   const {action,id,profile}=req.body||{}
   if(action==='connections'){
    const [rows,choices,epoch]=await Promise.all([listGrants(owner,prefix),sandboxProfiles(owner),read(epochKey(owner))])
    const names=new Map(choices.map(p=>[p.id,p.name]))
    const connections=rows.filter(row=>row.epoch===(epoch??null)&&valid(row)).map(row=>({
     id:row.id,name:row.name||'Local agent',profile:names.get(row.profile)||'Profile unavailable',expiresAt:Number(row.until)
    }))
    return res.json({connections})
   }
   if(action==='disconnect'){
    await mutate(epochKey(owner),()=>random())
    return res.json({ok:true})
   }
   requireGrant(typeof id==='string'&&/^[a-f0-9]{64}$/.test(id))
   if(action==='revoke'){
    await mutate(grantKey(id),current=>{
     requireGrant(valid(current)&&current.owner===owner&&current.refresh)
     return {until:0}
    })
    return res.json({ok:true})
   }
   const g=await read(grantKey(id))
   if(action==='status'){
    requireGrant(valid(g)&&g.owner===owner&&(g.code||g.refresh))
    const epoch=await read(epochKey(owner))??null
    requireGrant(epoch===g.epoch)
    return res.json({connected:Boolean(g.refresh)})
   }
   requireGrant(valid(g)&&g.state&&!g.code)
   const choices=await sandboxProfiles(owner)
   if(action==='review')return res.json({client:g.name,callback:g.redirect,profiles:choices})
   requireGrant(action==='deny'||action==='approve'&&choices.some(p=>p.id===profile))
   const epoch=await read(epochKey(owner))??null
   const code=id+'.'+random()
   await mutate(grantKey(id),current=>{
    requireGrant(valid(current)&&current.state===g.state&&!current.code)
    if(action==='deny')return {until:0}
    return {owner,profile,epoch,client:g.client,redirect:g.redirect,challenge:g.challenge,code:digest(code),until:Date.now()+minute}
   })
   const redirect=new URL(g.redirect)
   redirect.searchParams.set('state',g.state)
   if(action==='deny')redirect.searchParams.set('error','access_denied')
   else redirect.searchParams.set('code',code)
   return res.json({redirect:redirect.href})
  }catch(e){return res.sendStatus(e.status===401?401:e instanceof InvalidGrantError?400:503)}
 })
 app.all('/api/mcp',limit,async(req,res)=>{
  res.set('Cache-Control','no-store')
  if(req.headers.origin&&req.headers.origin!==origin)return res.sendStatus(403)
  let info
  try{info=await provider.verifyAccessToken(/^Bearer ([^. ]+\.[^ ]+)$/i.exec(req.headers.authorization||'')?.[1])}
  catch(e){
   if(!(e instanceof InvalidGrantError))return res.sendStatus(503)
   res.set('WWW-Authenticate','Bearer resource_metadata="'+origin+'/.well-known/oauth-protected-resource/api/mcp", scope="sandbox"')
   return res.sendStatus(401)
  }
  if(req.method!=='POST')return res.set('Allow','POST').sendStatus(405)
  if(!req.is('application/json')||Array.isArray(req.body))return res.sendStatus(400)
  const {owner,profile}=info.extra
  let allowed
  async function request(query,body,reference){
   allowed??=(await sandboxProfiles(owner)).some(p=>p.id===profile)
   if(!allowed)throw new SandboxError('Reconnect to an available profile.')
   if(query.view==='capabilities')return {businessSimulation:1}
   const response={status(){return this},json(data){this.data=data}}
   await handler(async()=>({userId:owner}),{read,mutate,resolveProfile:async()=>profile})({
    method:body?'POST':'GET',body,query:{...query,profileId:profile},
    headers:reference?{'idempotency-key':digest('mcp:'+reference)}:{}
   },response)
   if(!response.data?.ok)throw new SandboxError(response.data?.error||'Test payment unavailable.')
   return response.data
  }
  const server=sandboxTools({request,SANDBOX_ASSETS:assets,portal:true,renderGuide:true})
  const transport=new StreamableHTTPServerTransport({sessionIdGenerator:undefined,enableJsonResponse:true})
  res.once('close',()=>{void server.close().catch(()=>{})})
  try{
   await server.connect(transport)
   await transport.handleRequest(req,res,req.body)
  }catch{if(!res.headersSent)res.sendStatus(500)}
 })
}
