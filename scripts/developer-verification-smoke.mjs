import {businessAgreement,agreementVersion} from '../src/developer/businessAgreement.ts'
import assert from 'node:assert/strict'
import {createDeveloperProjectsHandler,developerPolicyFromStore} from '../api/developer-projects.ts'
import {sealVerification,openVerification,inspectBusinessDocument,validateBusinessSubmission} from '../api/developer-verification.ts'
const secret='test-business-verification-secret-more-than-32-characters'
let countryProfiles
let identity={userId:'builder',email:'builder@example.test'},store,sequence=0
const projectId='dev_business12345678',ownerId='owner-12345678'
const env={OPERATIONS_FOUNDER_EMAILS:'admin@example.test',OPERATIONS_GRANTS_JSON:JSON.stringify([{email:'engineer@example.test',workspaceId:projectId,roles:['engineering']}])}
const documents=new Map()
const handler=createDeveloperProjectsHandler({hasStore:()=>true,read:async key=>key==='hashpaylink:developer-business-profiles:v1'?countryProfiles:store,mutate:async(key,update)=>{if(key==='hashpaylink:developer-business-profiles:v1'){countryProfiles=update(countryProfiles);return countryProfiles}store=update(store);return store},verify:async()=>identity,
 requireVerification:()=>true,operationsEnv:()=>env,portalSecret:()=>secret,now:()=>new Date('2026-10-27T12:00:00Z'),createProjectId:()=>projectId,createKeyId:()=>`key_${++sequence}`,createSecret:()=>`hpl_live_test_${sequence}`,
 validateWebhook:async()=>{},documents:{write:async(_p,d,bytes)=>documents.set(d.id,sealVerification(bytes.toString('base64'),secret)),read:async(_p,d)=>Buffer.from(openVerification(documents.get(d.id),secret),'base64'),remove:async(_p,id)=>{documents.delete(id)}}})
async function call(action,extra={},method='POST'){const res={statusCode:200,headers:{},setHeader(k,v){this.headers[k]=v},status(code){this.statusCode=code;return this},json(body){this.body=body;return this},send(body){this.body=body;return this}};await handler({method,query:{workspace:projectId},headers:{},body:{action,projectId,...extra}},res);return res}
assert.equal((await call('create',{name:'Builder app',checkoutMode:'human',capabilities:['hosted_checkout']})).statusCode,201)
assert.equal(store.projects[projectId].businessVerification.required,true)
const project=store.projects[projectId];Object.assign(project,{settlementStatus:'ready',website:'https://example.test',useCase:'Example payment product',allowedOrigins:['https://example.test'],networks:['base'],defaultNetwork:'base',recipients:{base:'0x1111111111111111111111111111111111111111'}})
assert.equal((await call('create-key',{environment:'live'})).statusCode,409,'New wallet checkout must wait for verification')
store.projects[projectId].capabilities=['polymarket_funding']
assert.equal((await call('create-key',{environment:'live'})).statusCode,409)
store.projects[projectId].capabilities=['hosted_checkout']
assert.equal((await call('set-builder-country',{profileId:'business_'+projectId,country:'NG'})).statusCode,200)
const application={companyName:'Example Ltd',tradingName:'Example',phone:'+2348000000000',website:'https://example.test',address:'Example street, Abuja',registrationNumber:'RC123456',country:'NG',description:'Software payment service',attested:true,owners:[{id:ownerId,fullName:'Example Owner',birthDate:'1990-01-01',address:'Example residential address',ownership:'100',pep:false,idType:'Passport',idNumber:'TEST-ID-123',issuingCountry:'NG',bvn:'',nin:'',controlPerson:true,director:true}]}
assert.equal((await call('verification-save',{application:{...application,country:'US'},revision:project.businessVerification.revision})).statusCode,409)
// Continue as a fresh business with no pre-existing country.
countryProfiles=undefined
delete store.projects[projectId].profileCountry
let saved=await call('verification-save',{application,revision:0});assert.equal(saved.statusCode,200)
assert.equal(JSON.stringify(store).includes('TEST-ID-123'),false)
assert.equal(JSON.parse(openVerification(store.projects[projectId].businessVerification.cipher,secret)).owners[0].director,true)
assert.equal((await call('verification-submit',{application,revision:1})).statusCode,400)
assert.equal((await call('verification-save',{application,revision:0})).statusCode,409)
let revision=1
for(const slot of ['incorporation','articles','business-address','owner-id:'+ownerId,'owner-address:'+ownerId]){const result=await call('verification-upload',{revision,slot,filename:'evidence.pdf',bytes:Buffer.from('%PDF-1.7\nsynthetic test')});assert.equal(result.statusCode,200,result.body?.error);revision=result.body.verification.revision}
for(const slot of ['incorporation','articles','business-address','owner-id:'+ownerId,'owner-address:'+ownerId])assert.throws(()=>validateBusinessSubmission(application,store.projects[projectId].businessVerification.documents.filter(d=>d.slot!==slot)),{status:400})
assert.deepEqual(store.projects[projectId].businessVerification.documents.map(d=>d.slot).sort(),['articles','business-address','incorporation','owner-address:'+ownerId,'owner-id:'+ownerId])
const agreement={accepted:true,text:businessAgreement(application.companyName,false),version:agreementVersion}
for(const invalid of [undefined,{...agreement,accepted:false},{...agreement,version:'stale'},{...agreement,text:'changed'}])
 assert.equal((await call('verification-submit',{application,revision,agreement:invalid})).statusCode,400)
assert.equal((await call('verification-submit',{application,revision,agreement})).statusCode,200);revision++
const event=store.projects[projectId].businessVerification.history.at(-1)
assert.equal(openVerification(event.agreement.sealedText,secret),agreement.text)
assert.equal(event.agreement.digest.length,64)
assert.equal(event.actor,identity.userId)
assert.equal((await call('verification-read')).body.acceptedAgreement,agreement.text)
assert.ok(!JSON.stringify(event).includes(application.companyName))
assert.equal((await call('verification-submit',{application,revision:revision-1,agreement})).statusCode,409)
const correction=await call('verification-request-change',{area:'Company documents',revision})
assert.equal(correction.statusCode,200);revision++
assert.equal(correction.body.verification.status,'submitted')
assert.equal((await call('verification-request-change',{area:'Company documents',revision})).statusCode,409)
assert.equal(store.projects[projectId].profileCountry,'NG')
assert.equal((await call('create-key',{environment:'live'})).statusCode,409)
assert.equal((await call('verification-save',{application,revision})).statusCode,409)
const documentId=store.projects[projectId].businessVerification.documents[0].id
identity={userId:'stranger',email:'stranger@example.test'}
assert.equal((await call('verification-read')).statusCode,404)
assert.equal((await call('verification-download',{documentId})).statusCode,404)
identity={userId:'engineer',email:'engineer@example.test'}
assert.equal((await call('admin-verification-read')).statusCode,403)
identity={userId:'admin',email:'admin@example.test'}
assert.equal((await call('admin-verification-read')).statusCode,200)
const declined=await call('admin-verification-review',{revision,decision:'decline_change',feedback:'The documents are already up to date.'})
assert.equal(declined.statusCode,200);revision++
assert.equal(declined.body.verification.status,'submitted')
assert.equal(declined.body.verification.changeRequest,undefined)
const download=await call('admin-verification-download',{documentId});assert.equal(download.statusCode,200);assert.equal(download.headers['Content-Type'],'application/octet-stream')
assert.equal((await call('admin-verification-review',{revision,decision:'approved',checksComplete:true})).statusCode,400)
assert.equal((await call('admin-verification-review',{revision:revision-1,decision:'approved',checksComplete:true,smileReference:'SMARTCHECK-123'})).statusCode,409)
assert.equal((await call('admin-verification-review',{revision,decision:'approved',checksComplete:true,smileReference:'SMARTCHECK-123'})).statusCode,200);revision++
identity={userId:'builder',email:'builder@example.test'}
const linked=(await call('',{},'GET')).body.builderProfiles.find(item=>item.id==='business_'+projectId)
assert.equal(linked.country,'NG')
assert.equal(linked.name,application.companyName)
const key=await call('create-key',{environment:'live'});assert.equal(key.statusCode,201,key.body?.error)
assert.ok(developerPolicyFromStore(store,key.body.apiKey,secret))
identity={userId:'admin',email:'admin@example.test'}
identity={userId:'builder',email:'builder@example.test'}
assert.equal((await call('verification-request-change',{revision,area:'other'})).statusCode,400)
const update=await call('verification-request-change',{revision,area:'Business details'})
assert.equal(update.body.verification.status,'approved');revision++
assert.equal((await call('verification-request-change',{revision,area:'Company documents'})).statusCode,409)
assert.ok(developerPolicyFromStore(store,key.body.apiKey,secret))
identity={userId:'admin',email:'admin@example.test'}
const accessBefore=await call('admin-verification-read')
assert.equal(accessBefore.body.verification.changeRequest.area,'Business details')
assert.equal(accessBefore.body.paymentAccess.operationalStatus,'active')
const originalKeys=JSON.stringify(store.projects[projectId].keys)
assert.equal((await call('admin-suspend',{reason:'short'})).statusCode,400)
assert.equal((await call('admin-suspend',{reason:'Multiple purchase complaints require investigation.'})).statusCode,200)
const blocked=await call('admin-verification-read')
assert.equal(blocked.body.verification.status,'approved')
assert.equal(blocked.body.paymentAccess.operationalStatus,'suspended')
assert.equal(blocked.body.paymentAccess.suspendedBy,'admin@example.test')
assert.equal(blocked.body.paymentAccess.operations.at(-1).reason,'Multiple purchase complaints require investigation.')
assert.equal(developerPolicyFromStore(store,key.body.apiKey,secret),null)
assert.equal(JSON.stringify(store.projects[projectId].keys),originalKeys)
assert.equal((await call('admin-reactivate',{reason:'Investigation completed and issues resolved.'})).statusCode,200)
assert.ok(developerPolicyFromStore(store,key.body.apiKey,secret))
assert.equal((await call('admin-verification-read')).body.paymentAccess.operations.at(-1).reason,'Investigation completed and issues resolved.')
assert.equal((await call('admin-verification-review',{revision,decision:'changes_requested',feedback:'Please provide updated address evidence.'})).statusCode,200)
assert.equal(developerPolicyFromStore(store,key.body.apiKey,secret),null)
revision++
identity={userId:'builder',email:'builder@example.test'}
const reopened=await call('verification-read');assert.equal(reopened.statusCode,200)
assert.equal(reopened.body.verification.changeRequest,undefined)
assert.equal(reopened.body.verification.correctionArea,'Business details')
assert.equal(reopened.body.verification.feedback,'Please provide updated address evidence.')
assert.equal((await call('verification-save',{application,revision})).statusCode,200);revision++
assert.equal(store.projects[projectId].businessVerification.feedback,'Please provide updated address evidence.')
assert.equal(developerPolicyFromStore(store,key.body.apiKey,secret),null,'saving changes must not restore payment access')
const extra=await call('verification-upload',{revision,slot:'aml',filename:'requested-policy.pdf',bytes:Buffer.from('%PDF-1.7\nsynthetic additional evidence')})
assert.equal(extra.statusCode,200);revision++
assert.equal((await call('verification-submit',{application,revision,agreement})).statusCode,200);revision++
assert.equal(store.projects[projectId].profileCountry,'NG')
assert.equal((await call('create-key',{environment:'live'})).statusCode,409)
assert.equal(developerPolicyFromStore(store,key.body.apiKey,secret),null,'resubmission must not restore payment access')
assert.equal((await call('create-key',{environment:'live'})).statusCode,409)
identity={userId:'admin',email:'admin@example.test'}
assert.equal((await call('admin-verification-review',{revision,decision:'approved',checksComplete:false,smileReference:'SMARTCHECK-SECOND'})).statusCode,400)
assert.equal((await call('admin-verification-review',{revision,decision:'approved',checksComplete:true,smileReference:'SMARTCHECK-SECOND'})).statusCode,200);revision++
assert.ok(developerPolicyFromStore(store,key.body.apiKey,secret),'reviewer reapproval restores eligible access')
store.projects[projectId].settlementStatus='review_required'
identity={userId:'builder',email:'builder@example.test'}
assert.equal((await call('create-key',{environment:'live'})).statusCode,409,'KYB approval alone cannot replace settlement setup')

assert.ok(store.projects[projectId].businessVerification.history.some(h=>h.action==='document_downloaded'))
assert.throws(()=>inspectBusinessDocument(Buffer.from('<svg/>'),'file.png','aml',new Date().toISOString()),{status:400})
assert.throws(()=>inspectBusinessDocument(Buffer.alloc(5*1024*1024+1),'file.pdf','aml',new Date().toISOString()),{status:400})
assert.throws(()=>validateBusinessSubmission({...application,owners:[{...application.owners[0],birthDate:'2020-01-01'}]},store.projects[projectId].businessVerification.documents),{status:400})
console.log('PASS encrypted storage, required evidence, revision locks, owner isolation, reviewer permissions, audited downloads, approval gating and reopening.')
