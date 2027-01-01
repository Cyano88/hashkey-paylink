import assert from 'node:assert/strict'
import {createDeveloperProjectsHandler} from '../api/developer-projects.ts'
import {createDeveloperSandboxHandler} from '../api/developer-sandbox.ts'
import {builderProfilesForProjects,projectBuilderProfileId} from '../src/lib/builderProfiles.ts'
const stores=new Map();let owner='owner-a',sequence=0
const deps={hasStore:()=>true,portalSecret:()=> 'builder-profile-test-secret-at-least-32-characters',read:async k=>structuredClone(stores.get(k)),mutate:async(k,fn)=>{const value=fn(structuredClone(stores.get(k)));stores.set(k,value);return value},verify:async()=>({userId:owner,email:'builder@example.test'}),requireVerification:()=>true,now:()=>new Date(),createProjectId:()=>`dev_profile${++sequence}12345678`,createKeyId:()=>`key_${++sequence}`,createSecret:p=>p+'_'+sequence,receivingWallets:async()=>({}),validateWebhook:async()=>{},adminEmails:()=>'',adminUserIds:()=>''}
const images=new Map(),index=new Map()
deps.logos={
 list:async id=>index.get(id)||{},image:async id=>images.get(id),
 change:async(id,key,expected,png)=>{
  const record=index.get(id)||{}
  if((record[key]||'')!==expected)throw Object.assign(Error('Changed'),{status:409})
  images.delete(expected)
  record[key]=png?crypto.randomUUID():''
  if(png)images.set(record[key],png)
  index.set(id,record);return record[key]
 }
}
const handler=createDeveloperProjectsHandler(deps)
const recorder=()=>({statusCode:200,setHeader(){},status(n){this.statusCode=n;return this},json(b){this.body=b;return this}})
async function call(body,query={}){const r=recorder();await handler({method:body?'POST':'GET',body,query,headers:{}},r);return r}
let response=await call();assert.deepEqual(response.body.builderProfiles,[{id:'personal',name:'Personal',type:'individual'}])
const app=(name,extra={})=>call({action:'create',name,checkoutMode:'human',capabilities:['hosted_checkout'],...extra})
const early=await app('Before verification',{accountType:'individual',builderProfileId:'personal'})
assert.equal(early.statusCode,201)
assert.equal(early.body.project.profileCountry,undefined)
assert.equal((await call({action:'set-builder-country',profileId:'personal',country:'ZZ'})).statusCode,400)
assert.equal((await call({action:'set-builder-country',profileId:'personal',country:'NG',fullName:'Example Builder'})).statusCode,200)
const personal=(await app('Personal app',{accountType:'individual',builderProfileId:'personal'})).body.project
assert.equal(personal.builderProfileId,'personal')
const legacy=(await app('Existing company')).body.project
assert.equal(legacy.builderProfileId,'business_'+legacy.id)
const business=(await call({action:'create-builder-profile',name:'Example Limited',country:'NG'})).body.builderProfile
assert.equal(business.type,'business')
const businessApp=(await app('Business app',{accountType:'business',builderProfileId:business.id})).body.project
assert.equal(businessApp.builderProfileId,business.id)
assert.equal(businessApp.businessVerification.status,'not_started')
{
 const pixels=Buffer.alloc(192*192*4,127).toString('base64')
 const logo=async(overrides={})=>{
  const res=recorder()
  await handler({method:'PUT',headers:{},query:{},body:{action:'update-logo',scope:'app',pixels,builderProfileId:business.id,projectId:businessApp.id,expectedLogoId:'',...overrides}},res)
  return res
 }
 assert.equal((await logo({pixels:'not an image'})).statusCode,400)
 assert.equal((await logo({builderProfileId:'personal'})).statusCode,409)
 owner='owner-b'
 assert.equal((await logo()).statusCode,404)
 assert.equal((await logo({scope:'profile'})).statusCode,404)
 owner='owner-a'
 const saved=(await logo({scope:'profile',projectId:undefined})).body.logoId
 const appLogo=(await logo()).body.logoId
 assert.ok(saved&&appLogo&&saved!==appLogo)
 assert.equal((await logo()).statusCode,409)
 const cover=(overrides={})=>logo({action:'update-cover',expectedCoverId:'',pixels:Buffer.alloc(360*120*4,255).toString('base64'),...overrides})
 assert.equal((await cover({pixels})).statusCode,400)
 assert.equal((await cover({builderProfileId:'personal'})).statusCode,409)
 owner='owner-b'
 assert.equal((await cover()).statusCode,404)
 assert.equal((await cover({scope:'profile',projectId:undefined})).statusCode,404)
 owner='owner-a'
 const parentCover=(await cover({scope:'profile',projectId:undefined})).body.coverId
 const ownCover=(await cover()).body.coverId
 assert.ok(ownCover&&parentCover&&parentCover!==ownCover)
 assert.equal((await cover()).statusCode,409)
 const directory=(await call()).body
 assert.equal(directory.projects.find(p=>p.id===businessApp.id).coverId,ownCover)
 assert.equal(directory.builderProfiles.find(p=>p.id===business.id).coverId,parentCover)
 const png=Buffer.from(images.get(ownCover),'base64')
 assert.equal(png.readUInt32BE(16),360)
 assert.equal(png.readUInt32BE(20),120)
 assert.equal((await cover({pixels:null,expectedCoverId:parentCover})).statusCode,409)
 assert.equal((await cover({pixels:null,expectedCoverId:ownCover})).statusCode,200)
 assert.ok(!images.has(ownCover)&&images.has(parentCover)&&images.has(appLogo))
 assert.equal((await cover({scope:'profile',projectId:undefined,pixels:null,expectedCoverId:parentCover})).statusCode,200)
 assert.ok(!images.has(parentCover)&&images.has(saved))
 console.log('Cover dimensions, owner, profile, stale-write and independent removal passed.')
 assert.equal(directory.projects.find(p=>p.id===businessApp.id).logoId,appLogo)
 assert.equal(directory.builderProfiles.find(p=>p.id===business.id).logoId,saved)
 const img=recorder();img.send=b=>{img.bytes=b}
 await handler({method:'GET',headers:{},query:{resource:'logo',id:appLogo}},img)
 assert.equal(img.bytes.subarray(1,4).toString(),'PNG')
 assert.equal(img.bytes.readUInt32BE(16),192)
 assert.equal((await logo({pixels:null,expectedLogoId:appLogo})).statusCode,200)
 assert.ok(!images.has(appLogo)&&images.has(saved))
 const single=await logo({projectId:personal.id,builderProfileId:'personal'})
 assert.equal(single.statusCode,200)
 assert.equal((await logo({scope:'profile',pixels:null,expectedLogoId:saved})).statusCode,200)
 console.log('Logo upload, app/profile separation, individual ownership, cross-owner denial, stale changes, PNG output and removal passed.')
}
{
 const edit=async(extra={})=>{
  const r=recorder()
  await handler({method:'PUT',body:{action:'update-app-details',projectId:businessApp.id,builderProfileId:business.id,
   expectedUpdatedAt:businessApp.updatedAt,name:businessApp.name,supportEmail:'help@example.org',...extra},query:{},headers:{}},r)
  return r
 }
 assert.equal((await edit({builderProfileId:'personal'})).statusCode,409)
 assert.equal((await edit({supportEmail:'bad'})).statusCode,400)
 owner='owner-b'
 assert.equal((await edit()).statusCode,404)
 owner='owner-a'
 const result=await edit({name:'Preview merchant',productionAccess:true,webhookUrl:'https://example.org',capabilities:['marketplace_payments']})
 assert.equal(result.statusCode,200)
 assert.equal(result.body.project.name,'Preview merchant')
 assert.equal(result.body.project.supportEmail,'help@example.org')
 assert.equal((await edit()).statusCode,409)
 const after=(await call()).body.projects.find(p=>p.id===businessApp.id)
 for(const k of ['productionAccess','webhookUrl','capabilities','settlementMode','businessVerification','networks','recipients','keys'])assert.deepEqual(after[k],businessApp[k])
 assert.equal(after.receiptEmails.enabled,true)
 assert.equal((await edit({expectedUpdatedAt:after.updatedAt,supportEmail:''})).statusCode,200)
}
assert.equal((await app('Mismatched type',{accountType:'individual',builderProfileId:business.id})).statusCode,400)
response=await call(undefined,{profileId:business.id});assert.deepEqual(response.body.projects.map(p=>p.id),[businessApp.id])
response=await call(undefined,{profileId:'personal'});assert.deepEqual(response.body.projects.map(p=>p.id),[early.body.project.id,personal.id])
assert.equal((await call({action:'revoke-key',projectId:businessApp.id,builderProfileId:'personal',keyId:'fake'})).statusCode,409)
assert.equal((await call({action:'create-builder-profile',name:'x'})).statusCode,400)
owner='owner-b'
assert.equal((await call(undefined,{profileId:business.id})).statusCode,404)
assert.equal((await app('Foreign profile',{builderProfileId:business.id})).statusCode,404)
assert.deepEqual((await call()).body.builderProfiles.map(p=>p.id),['personal'])
owner='owner-a'
response=await call();const unset=response.body.builderProfiles.find(p=>p.id===legacy.builderProfileId)
assert.equal(unset.name,'Business profile not set');assert.equal(unset.needsSetup,true);assert.equal(unset.legacyAppName,'Existing company')
assert.equal((await app('Additional workspace app',{builderProfileId:legacy.builderProfileId})).statusCode,201)
owner='owner-b';assert.equal((await call({action:'setup-builder-profile',profileId:legacy.builderProfileId,name:'Stolen'})).statusCode,404);owner='owner-a'
assert.equal((await call({action:'setup-builder-profile',profileId:legacy.builderProfileId,name:'x'})).statusCode,400)
const before=structuredClone(stores.get('hashpaylink:developer-projects:v1'))
response=await call({action:'setup-builder-profile',profileId:legacy.builderProfileId,name:'Actual Company'})
assert.equal(response.statusCode,200);assert.equal(response.body.builderProfile.name,'Actual Company');assert.equal(response.body.builderProfile.needsSetup,undefined)
assert.deepEqual(stores.get('hashpaylink:developer-projects:v1'),before)
assert.equal((await call({action:'setup-builder-profile',profileId:legacy.builderProfileId,name:'Again'})).statusCode,409)
assert.equal((await call({action:'set-builder-country',profileId:legacy.builderProfileId,country:'UG'})).statusCode,200)
const sibling=(await app('Second app',{accountType:'business',builderProfileId:legacy.builderProfileId})).body.project
assert.equal(sibling.builderProfileId,legacy.builderProfileId)
const projectStore=stores.get('hashpaylink:developer-projects:v1');delete projectStore.projects[legacy.id]
response=await call();assert.ok(response.body.builderProfiles.some(p=>p.id===legacy.builderProfileId&&p.name==='Actual Company'))
const isolated=new Map()
const sandbox=createDeveloperSandboxHandler(deps.verify,{read:async k=>structuredClone(isolated.get(k)),mutate:async(k,fn)=>{const next=fn(structuredClone(isolated.get(k)));isolated.set(k,next);return next},resolveProfile:async(actor,id)=>{const profiles=builderProfilesForProjects(Object.values(projectStore.projects).filter(p=>p.ownerId===actor),Object.values(stores.get('hashpaylink:developer-business-profiles:v1').businessProfiles).filter(p=>p.ownerId===actor));if(!profiles.some(p=>p.id===id))throw Object.assign(Error('Profile not found'),{status:404});return id}})
async function simulation(body,profileId='personal',headers={}){const r=recorder();await sandbox({method:body?'POST':'GET',body,headers,query:profileId===undefined?{}:{profileId}},r);return r}
const sample={action:'create-checkout',amount:'1.50',network:'base',asset:'USDC',title:'Test',reference:'order-1'}
assert.equal((await simulation(sample,'personal',{'idempotency-key':'order-1234'})).statusCode,201)
assert.equal((await simulation(undefined,business.id)).body.payments.length,0)
assert.equal((await simulation(sample,business.id,{'idempotency-key':'order-1234'})).statusCode,201)
const first=(await simulation(undefined,'personal')).body.payments[0].id,second=(await simulation(undefined,business.id)).body.payments[0].id
assert.notEqual(first,second)
assert.equal((await simulation({action:'simulate',id:first,status:'paid'},business.id)).statusCode,404)
const testKey=(await simulation({action:'create-key'},business.id)).body.apiKey
assert.equal((await simulation(undefined,'personal',{'x-api-key':testKey})).statusCode,400)
owner='owner-b';assert.equal((await simulation(undefined,business.id)).statusCode,404)
assert.equal(isolated.size,2)
console.log('Builder profiles: legacy preservation, personal/business app isolation, immutable type and context, foreign owner rejection, independent sandbox data and key binding passed.')

// Removed app tombstones must not create business selector entries.
const deleted=(await app('Deleted app')).body.project
const deletedStore=stores.get('hashpaylink:developer-projects:v1')
deletedStore.projects[deleted.id].removal={status:'deleted'}
response=await call()
assert.ok(!response.body.projects.some(p=>p.id===deleted.id))
assert.ok(!response.body.builderProfiles.some(p=>p.id===deleted.builderProfileId))
assert.equal((await call(undefined,{profileId:deleted.builderProfileId})).statusCode,404)
const persistedAuto={id:deleted.builderProfileId,name:'Deleted app',type:'business'}
assert.deepEqual(builderProfilesForProjects([deletedStore.projects[deleted.id]],[persistedAuto]).map(p=>p.id),['personal'])
const explicit={...persistedAuto,name:'Explicit company',createdAt:new Date().toISOString()}
assert.ok(builderProfilesForProjects([deletedStore.projects[deleted.id]],[explicit]).some(p=>p.name==='Explicit company'))
const closed={...deletedStore.projects[deleted.id],removal:{status:'closed'}}
assert.ok(builderProfilesForProjects([closed]).some(p=>p.id===deleted.builderProfileId),'closed app history remains accessible')
console.log('Deleted app and inferred profile exclusion passed; explicit businesses and closed history preserved.')

owner='owner-a'
const secondBusiness=(await call({action:'create-builder-profile',name:'US Company',country:'US'})).body.builderProfile
assert.equal(secondBusiness.country,'US')
assert.equal((await call()).body.builderProfiles.find(p=>p.id===business.id).country,'NG')
assert.equal((await call({action:'set-builder-country',profileId:business.id,country:'US'})).statusCode,409)
assert.equal((await call()).body.projects.find(p=>p.id===personal.id).profileCountry,'NG')
owner='owner-b'
assert.equal((await call({action:'set-builder-country',profileId:business.id,country:'NG'})).statusCode,404)
assert.equal((await call()).body.builderProfiles.find(p=>p.id==='personal').country,undefined)
assert.equal((await call({action:'set-builder-country',profileId:'personal',country:'UG'})).statusCode,200)
owner='owner-a'
assert.equal((await call()).body.builderProfiles.find(p=>p.id==='personal').country,'NG')
assert.equal((await call()).body.projects.find(p=>p.id===personal.id).businessVerification.status,'not_started')
console.log('Country: profile-bound persistence, separate-country businesses, owner isolation, no approval side effects and worldwide profile selection passed.')

for(const country of ['KE','GB','CA','BR','JP','NZ']){const r=await call({action:'create-builder-profile',name:country+' Company',country});assert.equal(r.statusCode,201);assert.equal(r.body.builderProfile.country,country)}
assert.equal((await call({action:'create-builder-profile',name:'Invalid Country',country:'ZZ'})).statusCode,400)
console.log('Worldwide profile countries accepted without changing payment access; invalid codes rejected.')
