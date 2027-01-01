import test from 'node:test'
import assert from 'node:assert/strict'
import {hostingCommand} from '../src/hosting.mjs'
import {run} from '../src/cli.mjs'

const project='dev_abcd1234', service='srv-exampleservice'
function fixture(){
 let vault,registered,value,creates=0,writes=0,secret
 const scopes=['keys:manage','checkout:read','checkout:create']
 const deps={
  sessionStore:{read:async()=>({grant:{state:'approved',projectId:project,scopes,expiresAt:new Date(Date.now()+60000).toISOString()},token:'test'})},
  vaultStore:{read:async()=>structuredClone(vault),write:async v=>{vault=structuredClone(v)},withLock:async f=>f()},
  fetcher:async(url,init)=>{
   assert.equal(url,'https://developer.hashpaylink.com/api/v2/cli/keys')
   const b=JSON.parse(init.body)
   if(b.action==='create'){
    secret=b.apiKey
    assert.match(secret,/^hpl_app_[0-9a-f]{64}$/)
    creates++
    registered={id:'key_checkout123',scopes:b.scopes,expiresAt:new Date(Date.now()+86400000*b.expiresInDays).toISOString()}
    return Response.json({ok:true,projectId:project,key:registered})
   }
   assert.equal(b.action,'list')
   return Response.json({ok:true,projectId:project,keys:registered?[registered]:[]})
  },
  provider:{read:async()=>({label:'Backend',value}),write:async(t,v)=>{
   assert.deepEqual(t,{provider:'render',service})
   assert.equal(v,secret)
   writes++
   value=v
  }},
  confirm:async()=>true
 }
 return {deps,prepare:async(options={})=>(await hostingCommand('hosting prepare',{project,service,backend:true,...options},deps)).plan,
  apply:(p,options={})=>hostingCommand('hosting apply',{plan:p.id,...options},deps),
  stats:()=>[creates,writes],set:v=>{value=v},revoke:()=>{registered.revokedAt='now'},secret:()=>secret}
}
test('default checkout read only, no secret or provider changes before approval',async()=>{
 const f=fixture(),p=await f.prepare()
 assert.deepEqual(p.scopes,['checkout:read'])
 assert.deepEqual(f.stats(),[0,0])
 await assert.rejects(f.apply(p,{json:true}))
 await assert.rejects(f.apply(p,{'no-interactive':true}))
 f.deps.confirm=async()=>false
 await assert.rejects(f.apply(p))
 assert.deepEqual(f.stats(),[0,0])
})
test('checkout creation opt-in, explicit replacement, lost PUT response, no duplicate on retry',async()=>{
 const f=fixture()
 f.set('previous-secret')
 await assert.rejects(f.prepare())
 const p=await f.prepare({replace:true,'allow-create':true,'expires-in-days':'7'})
 const write=f.deps.provider.write
 f.deps.provider.write=async(...a)=>{await write(...a);throw Error('timeout')}
 const r=await f.apply(p)
 assert.equal(r.verified,true)
 assert.equal(r.deploymentTriggered,false)
 assert.ok(!JSON.stringify([p,r]).includes(f.secret()))
 assert.ok(!JSON.stringify([p,r]).includes('previous-secret'))
 assert.deepEqual(p.scopes,['checkout:read','checkout:create'])
 await f.apply(p)
 assert.deepEqual(f.stats(),[1,1])
 f.revoke()
 await assert.rejects(f.apply(p))
})
test('invalid IDs, scope escalation, drift during review and expired plans fail closed',async()=>{
 const f=fixture()
 for(const invalid of [{service:'../bad'},{project:'dev-other'},{backend:false},{'expires-in-days':31}])await assert.rejects(f.prepare(invalid))
 const p=await f.prepare()
 f.deps.confirm=async()=>{f.set('changed');return true}
 await assert.rejects(f.apply(p))
 const vault=await f.deps.vaultStore.read()
 vault.plans[0].expiresAt='2000-01-01'
 await f.deps.vaultStore.write(vault)
 await assert.rejects(f.apply(p))
 const session=await f.deps.sessionStore.read()
 session.grant.scopes=['keys:manage']
 f.deps.sessionStore.read=async()=>session
 await assert.rejects(f.prepare({replace:true}))
 assert.deepEqual(f.stats(),[0,0])
})
test('failed write can resume without issuing a second key',async()=>{
 const f=fixture(),p=await f.prepare()
 const write=f.deps.provider.write
 f.deps.provider.write=async()=>{throw Error('provider failed')}
 await assert.rejects(f.apply(p))
 f.deps.provider.write=write
 await f.apply(p)
 assert.deepEqual(f.stats(),[1,1])
})
test('CLI prepares real plan metadata only',async()=>{
 const f=fixture()
 let output=''
 const code=await run(['hosting','prepare','--project',project,'--service',service,'--backend','--json'],{...f.deps,env:{},stdout:{write:s=>{output+=s}}})
 assert.equal(code,0)
 const {plan}=JSON.parse(output)
 assert.equal(plan.variable,'HASHPAYLINK_API_KEY')
 assert.equal(plan.expected,undefined)
 assert.deepEqual(f.stats(),[0,0])
})
