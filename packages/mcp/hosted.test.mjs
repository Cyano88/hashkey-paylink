import {test} from 'node:test'
import assert from 'node:assert/strict'
import {createHash,randomBytes} from 'node:crypto'
import {createRequire} from 'node:module'
const express=createRequire(new URL('../../package.json',import.meta.url))('express')
import {mountHosted} from './hosted.mjs'
import {createDeveloperSandboxHandler,SANDBOX_ASSETS} from './dist/simulation.mjs'
import {Client} from '@modelcontextprotocol/sdk/client/index.js'
import {StreamableHTTPClientTransport} from '@modelcontextprotocol/sdk/client/streamableHttp.js'

test('hosted agent OAuth and test checkout',async t=>{
 const db=new Map(),app=express()
 app.use((req,res,next)=>{req.headers.host='developer.hashpaylink.com';next()})
 app.use(express.json())
 mountHosted(app,{listGrants:async(owner,prefix)=>[...db.entries()].filter(([key,g])=>key.startsWith(prefix+'grant:')&&g.owner===owner&&g.refresh).map(([key,g])=>({...g,id:key.split(':').pop(),name:db.get(prefix+'client:'+g.client).client_name})),read:async k=>structuredClone(db.get(k)),mutate:async(k,fn)=>{const v=fn(structuredClone(db.get(k)));db.set(k,v);return v},
 verify:async(req)=>{if(req.headers.authorization==='Bearer other')return {userId:'other'};if(req.headers.authorization!=='Bearer owner')throw Object.assign(Error(),{status:401});return {userId:'test'}},
 profiles:async()=>[{id:'personal',name:'Personal'},{id:'business_ready123',type:'business',name:'Lunchroom'},
 {id:'business_legacy01',type:'business',name:'Business profile not set',needsSetup:true},
 {id:'business_legacy02',type:'business',name:'Business profile not set'}],handler:createDeveloperSandboxHandler,assets:SANDBOX_ASSETS,limit:(q,r,next)=>next()})
 const listen=app.listen(0,'127.0.0.1')
 t.after(()=>listen.close())
 await new Promise(resolve=>listen.once('listening',resolve))
 const base='http://127.0.0.1:'+listen.address().port
 const resource='https://developer.hashpaylink.com/api/mcp'
 const post=(path,body,authorization='')=>fetch(base+path,{method:'POST',headers:{authorization,'content-type':'application/json'},body:JSON.stringify(body)})
 assert.equal((await post('/api/mcp',{})).status,401)
 assert.equal((await (await fetch(base+'/.well-known/oauth-protected-resource/api/mcp')).json()).resource,resource)
 const register=uri=>post('/register',{redirect_uris:[uri],token_endpoint_auth_method:'none',client_name:'Codex'})
 assert.equal((await register('https://example.com/callback')).status,400)
 const redirect_uri='http://127.0.0.1:4251/callback'
 const {client_id}=await (await register(redirect_uri)).json()
 assert.ok(client_id)
 const code_verifier=randomBytes(40).toString('base64url')
 const params={client_id,redirect_uri,resource,state:'test-state',response_type:'code',code_challenge_method:'S256',code_challenge:createHash('sha256').update(code_verifier).digest('base64url')}
 const authorize=async()=>new URL((await fetch(base+'/authorize?'+new URLSearchParams(params),{redirect:'manual'})).headers.get('location')).searchParams.get('id')
 const id=await authorize()
 assert.ok(id)
 const consent=(action,profile='personal',requestId=id)=>post('/api/mcp/consent',{id:requestId,action,profile},'Bearer owner')
 assert.equal((await post('/api/mcp/consent',{action:'review',id})).status,401)
 assert.equal((await consent('approve','other')).status,400)
 assert.deepEqual((await (await consent('review')).json()).profiles.map(p=>p.name),['Personal','Lunchroom'])
 assert.equal((await consent('approve','business_legacy01')).status,400)
 assert.equal((await consent('approve','business_legacy02')).status,400)
 const denied=await (await consent('deny','personal',await authorize())).json()
 assert.equal(new URL(denied.redirect).searchParams.get('error'),'access_denied')
 const list=async()=> (await (await consent('connections')).json()).connections
 const url=new URL((await (await consent('approve')).json()).redirect)
 assert.deepEqual(await list(),[])
 assert.deepEqual(await (await consent('status')).json(),{connected:false})
 assert.equal(url.searchParams.get('state'),params.state)
 assert.equal((await consent('approve')).status,400)
 const token=body=>fetch(base+'/token',{method:'POST',body:new URLSearchParams({client_id,resource,...body})})
 const exchange={grant_type:'authorization_code',code:url.searchParams.get('code'),code_verifier,redirect_uri}
 assert.equal((await token({...exchange,code_verifier:'wrong'})).status,400)
 assert.equal((await token({...exchange,resource:'https://example.com'})).status,400)
 const {access_token,refresh_token}=await (await token(exchange)).json()
 assert.ok(access_token)
 assert.deepEqual(await (await consent('status')).json(),{connected:true})
 const [row]=await list()
 assert.deepEqual(row,{id,name:'Codex',profile:'Personal',expiresAt:db.get('hashpaylink:mcp:v1:grant:'+id).until})
 for(const action of ['status','revoke'])assert.equal((await post('/api/mcp/consent',{id,action},'Bearer other')).status,400)
 const second=await authorize()
 const redirect=new URL((await (await consent('approve','business_ready123',second)).json()).redirect)
 const other=await (await token({...exchange,code:redirect.searchParams.get('code')})).json()
 assert.ok(other.access_token)
 assert.equal((await list()).length,2)
 assert.equal((await consent('revoke','personal',second)).status,200)
 assert.equal((await post('/api/mcp',{},'Bearer '+other.access_token)).status,401)
 assert.equal((await token({grant_type:'refresh_token',refresh_token:other.refresh_token})).status,400)
 assert.deepEqual(await list(),[row])
 assert.equal((await token(exchange)).status,400)
 const client=new Client({name:'demo',version:'1'})
 t.after(()=>client.close())
 await client.connect(new StreamableHTTPClientTransport(new URL(base+'/api/mcp'),{requestInit:{headers:{Authorization:'Bearer '+access_token}}}))
 assert.equal((await client.listTools()).tools.length,7)
 const setup=await client.callTool({name:'prepare_render_setup',arguments:{projectId:'dev_12345678',serviceId:'srv-fixture0001'}})
 assert.equal(setup.structuredContent.productionChanged,false)
 assert.doesNotMatch(setup.structuredContent.authorize,/checkout:create/)
 assert.ok((await client.callTool({name:'prepare_render_setup',arguments:{projectId:'dev_12345678',serviceId:'srv-bad;echo'}})).isError)
 const resp=await client.callTool({name:'create_test_payment',arguments:{reference:'abc',title:'Test',amount:'10',channel:'marketplace'}})
 assert.equal(resp.structuredContent.business.total,'10.1')
 const refresh={grant_type:'refresh_token',refresh_token}
 const next=await (await token(refresh)).json()
 assert.ok(next.access_token)
 assert.equal((await token(refresh)).status,400)
 assert.equal((await post('/api/mcp',{},'Bearer '+access_token)).status,401)
 await consent('disconnect')
 assert.deepEqual(await list(),[])
 assert.equal((await consent('status')).status,400)
 assert.equal((await post('/api/mcp',{},'Bearer '+next.access_token)).status,401)
 assert.equal((await token({...refresh,refresh_token:next.refresh_token})).status,400)
})
