import assert from 'node:assert/strict'
import {build} from 'esbuild'
import {createHmac,createHash} from 'node:crypto'
process.env.SMILE_PARTNER_ID='fixture';process.env.SMILE_API_KEY='fixture-secret';process.env.SMILE_ENVIRONMENT='sandbox';process.env.POCKET_KYC_IDENTITY_MATCH_KEY='fixture-secret'
const state={values:new Map(),tail:Promise.resolve(),calls:[],result:null,tokenFailure:0,restricted:false,statusFailure:false};globalThis.__kycV3Fixture=state
const mocks={
 'render-durable-store':`export const readDurableJson=async k=>structuredClone(globalThis.__kycV3Fixture.values.get(k));export const mutateDurableJson=async(k,f)=>{const s=globalThis.__kycV3Fixture;const p=s.tail.then(async()=>{const v=await f(structuredClone(s.values.get(k)));s.values.set(k,v);return structuredClone(v)});s.tail=p.catch(()=>{});return p}`,
 'local-currency-profile':`export const verifiedPrivyUser=async req=>{if(!req.headers.authorization)throw Object.assign(Error('Sign in'),{status:401});return{userId:req.headers.authorization,email:'test@example.invalid'}}`,
}
await build({entryPoints:['api/pocket/kyc-v3.ts'],outfile:'.codex-temp/kyc-v3-fixture.cjs',bundle:true,platform:'node',format:'cjs',packages:'external',plugins:[{name:'fixture',setup(b){b.onResolve({filter:/.*/},args=>{const key=Object.keys(mocks).find(k=>args.path.endsWith('/'+k+'.js'));if(key)return{path:key,namespace:'fixture'}});b.onLoad({filter:/.*/,namespace:'fixture'},args=>({contents:mocks[args.path],loader:'js'}))}}]})
const {default:m}=await import('../.codex-temp/kyc-v3-fixture.cjs')
globalThis.fetch=async(url,init)=>{state.calls.push({url,init});if(url.includes('/v1/services?'))return new Response(JSON.stringify({hosted_web:{doc_verification:{NG:{id_types:state.legacyDocs?{NATIONAL_ID:{label:'National ID'}}:{}}}}}));if(url.includes('/v3/services/supported_documents'))return new Response(JSON.stringify({valid_documents:[{country:{code:'NG'},id_types:[{code:'PASSPORT'},{code:'DRIVERS_LICENSE'},{code:'IDENTITY_CARD'}]}]}));if(url.endsWith('/v3/services/config'))return new Response(JSON.stringify({idSelection:{biometric_kyc:{NG:state.restricted?['BVN_MFA']:['BVN','NIN_V2']},doc_verification:{NG:['PASSPORT','DRIVERS_LICENSE','NATIONAL_ID']}}}));if(url.includes('/v3/replay/'))return new Response(JSON.stringify({status:'accepted'}),{status:202});if(url.includes('/v3/status/')&&state.statusFailure)throw Error('fixture network failure');if(url.endsWith('/v3/token'))return state.tokenFailure?new Response('{}',{status:state.tokenFailure}):new Response(JSON.stringify({token:'fixture-session'}));return new Response(JSON.stringify(state.result),{status:state.result?.status==='processing'?202:200})}
async function request(owner,body,headers={},query={},callback=false){const r={code:200,setHeader(){},status(c){this.code=c;return this},json(b){this.body=b;return this}};await(callback?m.pocketKycV3Callback:m.default)({method:'POST',headers:{authorization:owner,...headers},body,query},r);return r}
const job=id=>[...state.values.values()].flatMap(v=>v.jobs||[]).find(j=>j.id===id)
let sequence=0
function event(start,{name='Test Person',dob='1990-02-03',status='clear',product,fields={},fraud=false}={}){const j=job(start.body.jobId),providerId=j.providerJobId||'job_'+String(++sequence).padStart(26,'0'),userId='user_fixture';state.result={status,job_id:providerId,user_id:userId};const timestamp=new Date().toISOString(),signature=createHmac('sha256',process.env.SMILE_API_KEY).update(timestamp).update('fixture').update('sid_request').digest('base64');return{body:{status,product:product||m.v3Policy(j.method).apiProduct,partner_params:{internal_reference:j.id},id_fields:{full_name:name,date_of_birth:dob,...j.method==='government_id'?{country:'NG',id_type:'PASSPORT'}:{},...fields},antifraud:{summary:{fraud_detected:fraud}}},headers:{'response-timestamp':timestamp,'response-signature':signature,'job-id':providerId,'user-id':userId},query:{reference:j.id,proof:j.callbackProof}}}
const deliver=e=>request('',e.body,e.headers,e.query,true)
// Historical BVN-first records must keep their original retry and upgrade path.
const start=(owner,method='bvn')=>{
 const key='hashpaylink:pocket-kyc:v3:'+process.env.SMILE_ENVIRONMENT+':'+createHash('sha256').update(owner).digest('hex')
 if(method==='bvn'&&!state.values.has(key))state.values.set(key,{jobs:[{id:'legacy-'+owner,method:'bvn',environment:process.env.SMILE_ENVIRONMENT,status:'failed',failureReason:'session_failed',createdAt:0}]})
 return request(owner,{action:'start',consent:true,method})
}
assert.equal((await request('',{action:'start',consent:true})).code,401)
assert.equal((await request('alice',{action:'start'})).code,400)
assert.equal((await request('alice',{action:'start',consent:true,country:'KE'})).code,409)
assert.equal((await request('fresh-bvn',{action:'start',consent:true,method:'bvn'})).code,409)
state.restricted=true;const unavailable=await start('no-entitlement');assert.equal(unavailable.body.code,'KYC_METHOD_UNAVAILABLE');assert.equal(unavailable.body.retryable,false);assert.equal([...state.values.values()].some(v=>v.jobs?.some(j=>j.id===unavailable.body.jobId)),false);state.restricted=false;
const starts=await Promise.all([start('alice'),start('alice')]);assert.deepEqual(starts.map(x=>x.code).sort(),[200,409]);const first=starts.find(x=>x.code===200)
assert.equal(job(first.body.jobId).consent.granted,true);assert.equal(job(first.body.jobId).consent.noticeVersion,'pocket-smile-2026-09-24');assert.ok(Date.parse(job(first.body.jobId).consent.grantedAt));assert.equal(first.body.verification.idSelection.NG[0],'BVN');assert.equal(first.body.apiVersion,3)
assert.equal(JSON.stringify(first.body).includes(job(first.body.jobId).callbackProof),false,'Callback proof must not leave backend')
const mint=state.calls.find(x=>x.url.endsWith('/v3/token')&&x.init.body.has('payload'));const payload=JSON.parse(mint.init.body.get('payload'));assert.equal(payload.id_type,'BVN');assert.equal(payload.country,'NG');assert.ok(payload.callback_url.includes(job(first.body.jobId).callbackProof));assert.equal(JSON.parse(mint.init.body.get('partner_params')).internal_reference,first.body.jobId)
assert.equal((await request('bob',{action:'uploaded',jobId:first.body.jobId})).code,409)
assert.equal((await request('alice',{action:'resume',consent:true})).code,409,'Concurrent token mint blocked')
job(first.body.jobId).sessionAt=0;assert.equal((await request('alice',{action:'resume',consent:true})).body.jobId,first.body.jobId)
const hint=await request('alice',{action:'uploaded',jobId:first.body.jobId});assert.equal(hint.body.verified,false);assert.equal(hint.body.canResume,false);assert.equal((await request('alice',{action:'resume',consent:true})).code,409)
let e=event(first);assert.equal((await deliver({...e,headers:{...e.headers,'response-signature':'bad'}})).code,401)
assert.equal((await deliver({...e,query:{...e.query,proof:'0'.repeat(64)}})).code,401)
assert.equal((await deliver({...e,body:{...e.body,partner_params:{internal_reference:'other'}}})).code,409)
state.result.status='block';assert.equal((await deliver(e)).code,409,'Webhook cannot override provider truth');state.result.status='clear'
assert.equal((await deliver(e)).code,200);assert.equal((await deliver(e)).code,200,'Callback retry idempotent')
let status=await request('alice',{action:'status'});assert.equal(status.body.workflow.bvnPassed,true);assert.equal(status.body.verified,false)
const second=await start('alice','nin');assert.equal(second.code,200);assert.equal(second.body.verification.idSelection.NG[0],'NIN_V2');e=event(second);assert.equal((await deliver(e)).code,200);status=await request('alice',{action:'status'});assert.equal(status.body.workflow.complete,true);assert.equal(status.body.verified,false,'Sandbox cannot approve live POS');await assert.rejects(()=>m.requireV3ProductionKyc('alice'),/Complete identity/)
const mismatch=await start('mismatch');await deliver(event(mismatch));const mismatchSecond=await start('mismatch','government_id');await deliver(event(mismatchSecond,{name:'Other Person'}));assert.equal((await request('mismatch',{action:'status'})).body.failureReason,'identity_mismatch')
for(const[name,options]of [['empty',{dob:''}],['wrong-product',{product:'document_verification'}]]){const s=await start(name);const r=await deliver(event(s,options));if(name==='wrong-product')assert.equal(r.code,409);assert.notEqual((await request(name,{action:'status'})).body.status,'passed')}
const reviewCalls=state.calls.length;job(mismatchSecond.body.jobId).checkedAt=0;await request('mismatch',{action:'status'});assert.equal(state.calls.length,reviewCalls,'Known review does not repeatedly query or replay the same result');
const blocked=await start('provider-block');await deliver(event(blocked,{status:'block'}));assert.equal((await start('provider-block')).code,409,'Provider rejection needs review before repeat submission');
const docOwner=await start('doc');await deliver(event(docOwner));const docSecond=await start('doc','government_id');assert.deepEqual(docSecond.body.verification.idSelection.NG,['PASSPORT','DRIVERS_LICENSE'],'Documents intersect account permissions and valid capture types');await deliver(event(docSecond,{fields:{country:'US'}}));assert.notEqual((await request('doc',{action:'status'})).body.status,'passed')
state.tokenFailure=402;const payment=await start('wallet-empty');assert.equal(payment.code,503);assert.equal(payment.body.code,'KYC_FUNDING_REQUIRED');assert.equal(payment.body.retryable,false);state.tokenFailure=0;assert.equal((await start('wallet-empty')).code,200,'Failed token creation allows fresh attempt')
const recovery=await start('recovery');const recoveryEvent=event(recovery);state.statusFailure=true;assert.equal((await deliver(recoveryEvent)).code,503);assert.equal(job(recovery.body.jobId).providerJobId,recoveryEvent.headers['job-id']);state.statusFailure=false;
let replays=state.calls.filter(c=>c.url.includes('/v3/replay/')).length;await request('recovery',{action:'status'});assert.equal(state.calls.filter(c=>c.url.includes('/v3/replay/')).length,replays+1);assert.notEqual(job(recovery.body.jobId).status,'passed');await deliver(recoveryEvent);assert.equal(job(recovery.body.jobId).status,'passed');
const hinted=await start('browser-hint');await request('browser-hint',{action:'uploaded',jobId:hinted.body.jobId,submission:{jobId:recoveryEvent.headers['job-id'],userId:'user_fixture'}});assert.equal(job(hinted.body.jobId).providerJobId,undefined);
replays=state.calls.filter(c=>c.url.includes('/v3/replay/')).length;await request('browser-hint',{action:'status'});assert.equal(state.calls.filter(c=>c.url.includes('/v3/replay/')).length,replays+1);assert.equal(job(hinted.body.jobId).status,'pending');const replayCall=state.calls.filter(c=>c.url.includes('/v3/replay/')).at(-1);assert.ok(replayCall.init.body instanceof FormData);const replayUrl=new URL(replayCall.init.body.get('callback_url'));assert.equal(replayUrl.origin,'https://hashkey-paylink.onrender.com');assert.equal(replayUrl.searchParams.get('reference'),hinted.body.jobId);assert.equal(replayUrl.searchParams.get('proof'),job(hinted.body.jobId).callbackProof);assert.equal((await deliver({...recoveryEvent,query:{reference:hinted.body.jobId,proof:job(hinted.body.jobId).callbackProof}})).code,409,'Foreign hinted result must not approve another session');job(hinted.body.jobId).checkedAt=0;await request('browser-hint',{action:'status'});assert.equal(state.calls.filter(c=>c.url.includes('/v3/replay/')).length,replays+1,'Replay is throttled');
assert.equal((await request('browser-hint',{action:'uploaded',jobId:hinted.body.jobId,submission:{jobId:'bad',userId:'x'}})).code,400);
const bodyOnly=await start('body-id');const bodyEvent=event(bodyOnly);const {['job-id']:bodyJob,...bodyHeaders}=bodyEvent.headers;const bodyEnvelope={...bodyEvent,headers:bodyHeaders,body:{...bodyEvent.body,partner_params:{...bodyEvent.body.partner_params,job_id:bodyJob}}};assert.equal((await deliver({...bodyEnvelope,headers:{...bodyHeaders,'job-id':'job_'+'9'.repeat(26)}})).code,400,'Conflicting header and body references rejected');assert.equal((await deliver(bodyEnvelope)).code,200);assert.equal(job(bodyOnly.body.jobId).status,'passed');
const ownReplay=await start('own-replay');const ownEvent=event(ownReplay);await request('own-replay',{action:'uploaded',jobId:ownReplay.body.jobId,submission:{jobId:ownEvent.headers['job-id'],userId:ownEvent.headers['user-id']}});assert.equal((await deliver({...ownEvent,query:{}})).code,400);assert.equal(job(ownReplay.body.jobId).status,'pending');await request('own-replay',{action:'status'});const ownReplayUrl=new URL(state.calls.filter(c=>c.url.includes('/v3/replay/')).at(-1).init.body.get('callback_url'));assert.equal((await deliver({...ownEvent,query:Object.fromEntries(ownReplayUrl.searchParams)})).code,200);assert.equal(job(ownReplay.body.jobId).status,'passed');
const nameFix=await start('name-correction');const nameEvent=event(nameFix,{fields:{first_name:'Ada',last_name:'Example'},fraud:true});nameEvent.body.user_provided_info={given_names:'Example',last_name:'Ada'};nameEvent.body.antifraud={summary:{fraud_detected:true,fraud_sources:['fraud_risk']},fraud_risk:{risk_level:'low',risk_score:25},smile_secure:{status:'clear'}};
await deliver(nameEvent);assert.equal(job(nameFix.body.jobId).status,'passed','Authenticated clear is not overridden by advisory flags');job(nameFix.body.jobId).status='review';job(nameFix.body.jobId).failureReason='submitted_name_mismatch';delete job(nameFix.body.jobId).identityMatch;job(nameFix.body.jobId).checkedAt=Date.now();assert.equal((await request('name-correction',{action:'status'})).body.canCorrectNames,true);
assert.equal((await request('other-owner',{action:'correct_names',jobId:nameFix.body.jobId,consent:true})).code,409);
const corrections=await Promise.all([request('name-correction',{action:'correct_names',jobId:nameFix.body.jobId,consent:true}),request('name-correction',{action:'correct_names',jobId:nameFix.body.jobId,consent:true})]);assert.deepEqual(corrections.map(x=>x.code).sort(),[200,409]);const corrected=corrections.find(x=>x.code===200);assert.equal(corrected.body.status,'pending');assert.equal(corrected.body.workflow.bvnPassed,false);assert.equal(job(nameFix.body.jobId).supersededBy,corrected.body.jobId);await deliver(nameEvent);assert.equal(job(nameFix.body.jobId).status,'failed','Old callback cannot revive superseded verification');await deliver(event(corrected));assert.equal(job(corrected.body.jobId).status,'passed');
for(const riskLevel of ['medium','high']){const high=await start('name-'+riskLevel);const ev=event(high,{fields:{first_name:'Ada',last_name:'Example'},fraud:true});ev.body.user_provided_info=nameEvent.body.user_provided_info;ev.body.antifraud=structuredClone(nameEvent.body.antifraud);ev.body.antifraud.fraud_risk.risk_level=riskLevel;await deliver(ev);assert.equal((await request('name-'+riskLevel,{action:'status'})).body.status,'passed','Final provider verdict controls approval')}
for(const verdict of ['block','attention','error']) { const v=await start('verdict-'+verdict); await deliver(event(v,{status:verdict,fraud:false}));assert.notEqual(job(v.body.jobId).status,'passed') }
const held=await start('legacy-advisory');const heldEvent=event(held,{fraud:true});await deliver(heldEvent);const heldJob=job(held.body.jobId);heldJob.status='review';heldJob.failureReason='provider_fraud_review';heldJob.checkedAt=0;heldJob.replayBindingVersion=1;heldJob.replayAttempts=3;heldJob.replayedAt=Date.now();const beforeRecovery=state.calls.filter(c=>c.url.includes('/v3/replay/')).length;await request('legacy-advisory',{action:'status'});assert.equal(state.calls.filter(c=>c.url.includes('/v3/replay/')).length,beforeRecovery+1);await deliver(heldEvent);assert.equal(heldJob.status,'review');assert.equal(job(held.body.jobId).status,'passed');assert.equal(job(held.body.jobId).failureReason,undefined);
// Changing an unsubmitted Advanced method must preserve Basic and retire only that session.
const switchBasic=await start('switch-method');assert.equal((await request('switch-method',{action:'change_method',jobId:switchBasic.body.jobId})).code,409);await deliver(event(switchBasic));
const switchDoc=await start('switch-method','government_id');assert.equal(switchDoc.body.canChangeMethod,true);const retiredEvent=event(switchDoc);
assert.equal((await request('other-owner',{action:'change_method',jobId:switchDoc.body.jobId})).code,409);
const changed=await request('switch-method',{action:'change_method',jobId:switchDoc.body.jobId});assert.equal(changed.body.workflow.bvnPassed,true);assert.equal(changed.body.workflow.needsAdditional,true);assert.equal(changed.body.canResume,false);assert.equal(changed.body.canChangeMethod,false);
assert.equal((await deliver(retiredEvent)).code,409,'Retired callback must not approve');assert.equal((await request('switch-method',{action:'uploaded',jobId:switchDoc.body.jobId})).code,409);assert.equal((await request('switch-method',{action:'resume',consent:true})).code,409);
const switchNin=await start('switch-method','nin');assert.equal(switchNin.code,200);assert.equal(switchNin.body.verification.method,'nin');await request('switch-method',{action:'uploaded',jobId:switchNin.body.jobId});assert.equal((await request('switch-method',{action:'change_method',jobId:switchNin.body.jobId})).code,409,'Submitted check cannot be discarded');
const reviewBasic=await start('switch-review');await deliver(event(reviewBasic));const reviewDoc=await start('switch-review','government_id');job(reviewDoc.body.jobId).status='review';assert.equal((await request('switch-review',{action:'change_method',jobId:reviewDoc.body.jobId})).code,409);
console.log('PASS method switching preserves Basic, rejects foreign owners and retired callbacks, and cannot discard submitted/review checks.');
process.env.SMILE_ENVIRONMENT='production';assert.equal((await start('production')).code,503);process.env.SMILE_PRODUCTION_ENABLED='true';delete process.env.POCKET_KYC_IDENTITY_MATCH_KEY;assert.equal((await start('missing-match-key')).body.code,'KYC_MATCH_KEY_REQUIRED');process.env.POCKET_KYC_IDENTITY_MATCH_KEY='fixture-secret';assert.equal((await request('alice',{action:'status'})).body.status,'not_started');const prod=await start('production');await deliver(event(prod));process.env.SMILE_API_KEY='rotated-provider-key';const prodDoc=await start('production','government_id');await deliver(event(prodDoc));assert.equal((await request('production',{action:'status'})).body.verified,true);assert.equal(await m.requireV3ProductionKyc('production'),'Test Person')
const raw=JSON.stringify([...state.values.values()]);assert.equal(raw.includes('1990-02-03'),false);assert.equal(raw.includes('id_number'),false)
// New accounts: NIN Basic, identity-bound BVN Advanced; old accounts above stay valid.
const fresh=await request('nin-first',{action:'start',consent:true});assert.equal(fresh.code,200);assert.equal(fresh.body.verification.method,'nin');assert.equal(fresh.body.canChangeMethod,false)
assert.equal(job(fresh.body.jobId).tier,'basic');await deliver(event(fresh));
const basicStatus=await request('nin-first',{action:'status'});assert.equal(basicStatus.body.level,'basic');assert.equal(basicStatus.body.paymentLevel,'basic');assert.equal(basicStatus.body.workflow.basicMethod,'nin');assert.equal(basicStatus.body.workflow.bvnPassed,false);assert.equal(basicStatus.body.workflow.needsAdditional,true);assert.deepEqual(basicStatus.body.workflow.methods,['bvn','government_id'])
assert.equal((await request('nin-first',{action:'start',consent:true,method:'nin'})).code,409)
const advanced=await request('nin-first',{action:'start',consent:true,method:'bvn'});assert.equal(advanced.code,200);assert.equal(job(advanced.body.jobId).basicJobId,fresh.body.jobId);await deliver(event(advanced));assert.equal((await request('nin-first',{action:'status'})).body.level,'advanced');assert.equal(await m.requireV3ProductionKyc('nin-first'),'Test Person')
const freshMismatch=await request('nin-mismatch',{action:'start',consent:true});await deliver(event(freshMismatch));const wrongBvn=await request('nin-mismatch',{action:'start',consent:true,method:'bvn'});await deliver(event(wrongBvn,{name:'Other Person'}));const mismatchStatus=await request('nin-mismatch',{action:'status'});assert.equal(mismatchStatus.body.level,'basic');assert.equal(mismatchStatus.body.failureReason,'identity_mismatch')
// NIN-first document upgrade preserves Basic binding and method-switch safety.
for(const mismatch of [false,true]){
 const owner='nin-document-'+mismatch
 const first=await request(owner,{action:'start',consent:true});await deliver(event(first))
 const initial=await request(owner,{action:'start',consent:true,method:'bvn'})
 assert.equal(initial.body.canChangeMethod,true)
 assert.equal((await request(owner,{action:'change_method',jobId:initial.body.jobId})).body.level,'basic')
 const document=await request(owner,{action:'start',consent:true,method:'government_id'})
 assert.equal(document.code,200);assert.equal(document.body.verification.product,'doc_verification')
 assert.equal(job(document.body.jobId).basicJobId,first.body.jobId)
 await deliver(event(document,mismatch?{name:'Other Person'}:{}))
 assert.equal((await request(owner,{action:'status'})).body.level,mismatch?'basic':'advanced')
}
state.legacyDocs=true
const nationalBasic=await request('nin-national-document',{action:'start',consent:true});await deliver(event(nationalBasic))
const nationalDocument=await request('nin-national-document',{action:'start',consent:true,method:'government_id'})
assert.equal(nationalDocument.code,200);assert(nationalDocument.body.verification.idSelection.NG.includes('NATIONAL_ID'));assert(!nationalDocument.body.verification.idSelection.NG.includes('NIN_V2'))
await deliver(event(nationalDocument,{fields:{country:'NG',id_type:'NATIONAL_ID'}}));assert.equal((await request('nin-national-document',{action:'status'})).body.level,'advanced')
state.legacyDocs=false
console.log('PASS legacy-catalogue National ID document approval, Basic identity binding and no NIN-number substitution.')
console.log('PASS NIN-first document upgrades, identity mismatch denial and BVN-to-document switching.')
console.log('PASS NIN-first Basic, BVN-bound Advanced, fresh BVN bypass rejection, cross-identity denial and historical BVN-first compatibility.')
console.log('PASS method entitlement preflight, durable consent, stable identity match after provider key rotation, missing-callback replay, untrusted hint isolation, permanent errors, and V3 auth, bound token policy and callback proof, owner isolation, duplicate prevention, recovery, signed callback plus provider truth, replay, two-step identity matching, sandbox isolation, billing errors, and no raw ID/DOB persistence.')

const ugUnavailable=await request('uganda-no-access',{action:'start',country:'UG',method:'government_id',consent:true})
assert.equal(ugUnavailable.body.code,'KYC_METHOD_UNAVAILABLE');assert.equal(ugUnavailable.body.retryable,false)
assert.equal([...state.values.values()].some(v=>v.jobs?.some(j=>j.country==='UG')),false)
const previousFetch=globalThis.fetch
globalThis.fetch=async(url,init)=>{
 if(url.endsWith('/v3/services/config'))return new Response(JSON.stringify({idSelection:{doc_verification:{UG:['IDENTITY_CARD']}}}))
 if(url.includes('/v3/services/supported_documents')){assert.ok(url.endsWith('country_code=UG'));return new Response(JSON.stringify({valid_documents:[{country:{code:'UG'},id_types:[{code:'IDENTITY_CARD'}]}]}))}
 return previousFetch(url,init)
}
const ugStart=await request('uganda-allowed',{action:'start',country:'UG',method:'government_id',consent:true});assert.equal(ugStart.code,200);assert.deepEqual(ugStart.body.verification.idSelection,{UG:['IDENTITY_CARD']})
const ugBound=state.calls.filter(c=>c.url.endsWith('/v3/token')&&c.init.body?.get('product')).at(-1);assert.equal(JSON.parse(ugBound.init.body.get('payload')).country,'UG')
const ugEvent=event(ugStart,{fields:{country:'UG',id_type:'IDENTITY_CARD'}});await deliver(ugEvent);assert.equal((await request('uganda-allowed',{action:'status'})).body.level,'basic')
assert.equal((await request('uganda-allowed',{action:'start',country:'NG',method:'bvn',consent:true})).code,409)
const wrongUg=await request('uganda-wrong-doc',{action:'start',country:'UG',method:'government_id',consent:true});await deliver(event(wrongUg,{fields:{country:'NG',id_type:'IDENTITY_CARD'}}));assert.notEqual((await request('uganda-wrong-doc',{action:'status'})).body.level,'basic')
globalThis.fetch=previousFetch
console.log('PASS Uganda entitlement denial, document intersection, country-bound token, Basic-only approval and wrong-country rejection.')

const ugStatus=await request('uganda-allowed',{action:'status'});assert.equal(ugStatus.body.workflow.basicPassed,true);assert.equal(ugStatus.body.workflow.bvnPassed,false)

// Uganda Basic uses the documented V2 REST contract, never the hosted selfie flow.
const baseFetch=globalThis.fetch
let ugResult=null,ugSubmitCount=0,ugTimeout=false
const signed=value=>{const timestamp=new Date().toISOString();return {...value,timestamp,signature:createHmac('sha256',process.env.SMILE_API_KEY).update(timestamp).update('fixture').update('sid_request').digest('base64')}}
globalThis.fetch=async(url,init)=>{
 if(url.endsWith('/v3/services/config'))return new Response(JSON.stringify({idSelection:{basic_kyc:{UG:['NATIONAL_ID_NO_PHOTO']}}}))
 if(url.endsWith('/v2/verify_async')){ugSubmitCount++;const body=JSON.parse(init.body);assert.equal(body.country,'UG');assert.equal(body.id_type,'NATIONAL_ID_NO_PHOTO');assert.equal(body.secondary_id_number,'123456789');assert.equal(body.dob,'1990-02-03');assert.equal(body.first_name,undefined);if(ugTimeout)throw Error('timeout after accepted');return new Response(JSON.stringify({success:true}))}
 if(url.endsWith('/v1/job_status'))return new Response(JSON.stringify(signed(ugResult||{job_found:true,job_complete:false})))
 return baseFetch(url,init)
}
const ugInput={fullName:'Uganda Test User',idNumber:'CM123456789012',cardNumber:'123456789',dob:'1990-02-03'}
assert.equal(ugInput.idNumber.length,14)
assert.equal((await request('ug-invalid',{action:'start',country:'UG',consent:true,identity:{...ugInput,idNumber:'bad'}})).code,400)
const basic=await request('ug-basic',{action:'start',country:'UG',consent:true,identity:ugInput})
assert.equal(basic.code,200);assert.equal(basic.body.verification.method,'national_id');assert.equal(basic.body.token,undefined);assert.equal(basic.body.canResume,false)
assert.equal((await request('ug-basic',{action:'start',country:'UG',consent:true,identity:ugInput})).code,409);assert.equal(ugSubmitCount,1)
const setUgResult=(j,code='1020',changes={})=>{ugResult={job_found:true,job_complete:true,job_success:true,result:{SmileJobID:'fixture-ug',PartnerParams:{job_id:j.id,user_id:j.userId,job_type:5},ResultCode:code,Actions:{Verify_ID_Number:'Verified',DOB:'Exact Match',Secondary_ID_Number:'Exact Match',...changes}}}}
setUgResult(job(basic.body.jobId));assert.equal((await request('ug-basic',{action:'status'})).body.level,'basic');assert.equal(job(basic.body.jobId).legalName,undefined)
const partial=await request('ug-partial',{action:'start',country:'UG',consent:true,identity:ugInput});setUgResult(job(partial.body.jobId),'1021',{DOB:'No Match'});assert.equal((await request('ug-partial',{action:'status'})).body.level,'none');assert.equal(job(partial.body.jobId).failureReason,'uganda_partial_match')
const inconsistent=await request('ug-inconsistent',{action:'start',country:'UG',consent:true,identity:ugInput});setUgResult(job(inconsistent.body.jobId),'1020',{Secondary_ID_Number:'No Match'});assert.equal((await request('ug-inconsistent',{action:'status'})).body.level,'none')
const wrong=await request('ug-wrong-binding',{action:'start',country:'UG',consent:true,identity:ugInput});setUgResult(job(wrong.body.jobId));ugResult.result.PartnerParams.user_id='foreign';assert.equal((await request('ug-wrong-binding',{action:'status'})).code,502)
ugTimeout=true;assert.equal((await request('ug-timeout',{action:'start',country:'UG',consent:true,identity:ugInput})).code,503);const count=ugSubmitCount;assert.equal((await request('ug-timeout',{action:'start',country:'UG',consent:true,identity:ugInput})).code,409);assert.equal(ugSubmitCount,count)
const persisted=JSON.stringify([...state.values.values()]);for(const secret of [ugInput.idNumber,ugInput.cardNumber,ugInput.dob])assert.equal(persisted.includes(secret),false,'Raw identity details must not persist')
ugTimeout=false;ugResult=null
const callbackStart=await request('ug-callback',{action:'start',country:'UG',consent:true,identity:ugInput});const cj=job(callbackStart.body.jobId)
const cb=async proof=>{const res={code:200,status(code){this.code=code;return this},json(body){this.body=body;return this}};await m.pocketUgandaBasicCallback({query:{ug_basic:cj.id,proof},body:{ResultCode:'1020'}},res);return res}
assert.equal((await cb('0'.repeat(64))).code,401)
assert.equal((await cb(cj.callbackProof)).code,200);assert.equal(job(cj.id).status,'pending','Forged callback success cannot approve')
assert.equal((await cb(cj.callbackProof)).code,503,'Throttled callback must request redelivery')
job(cj.id).checkedAt=0;setUgResult(cj);assert.equal((await cb(cj.callbackProof)).code,200);assert.equal(job(cj.id).status,'passed')
globalThis.fetch=baseFetch
console.log('PASS Uganda Basic input validation, exact-match-only approval, no fabricated name, partial match review, result binding, duplicate/timeout guard and private fields excluded from storage.')

{
// All requests below use the same local fetch stub. No provider or customer data.
process.env.SMILE_ENVIRONMENT='production'
process.env.SMILE_PRODUCTION_ENABLED='true'
const allowNaira=owner=>process.env.POCKET_NAIRA_OWNER_SHA256=createHash('sha256').update(owner).digest('hex')
process.env.POCKET_NAIRA_FUNDING='true'
process.env.POCKET_NAIRA_ID_KEY='ab'.repeat(32)
state.restricted=false
state.statusFailure=false
state.tokenFailure=0
const naira={number:'01234567890',notice:'pocket-ngn-v1'}
const basicNin={action:'start',method:'nin',country:'NG',consent:true}
allowNaira('ng-new')
assert.equal((await request('other-user',{action:'status'})).body.offerNaira,undefined)
assert.equal((await request('ng-new',{action:'status'})).body.offerNaira,true)
allowNaira('bad-consent')
assert.equal((await request('bad-consent',{...basicNin,naira:{number:naira.number}})).code,400)
allowNaira('ng-new')
const fresh=await request('ng-new',{...basicNin,naira})
assert.equal(fresh.code,200)
const tokenPayload=()=>JSON.parse(state.calls.filter(c=>c.url.endsWith('/v3/token')).at(-1).init.body.get('payload'))
assert.equal(tokenPayload().id_number,naira.number)
assert.ok(!JSON.stringify(fresh.body).includes(naira.number))
const privateFields={first_name:'Test',last_name:'Person'}
const newVerdict=event(fresh,{fields:privateFields})
assert.equal((await deliver(newVerdict)).code,200)
const savedNew=job(fresh.body.jobId)
assert.equal(savedNew.bankProof.stage,'verified')
assert.ok(!JSON.stringify(savedNew).includes(naira.number))
assert.ok(!JSON.stringify(savedNew).includes('1990-02-03'))
assert.equal((await m.storedNairaPayer('ng-new',savedNew.providerJobId)).number,naira.number)
await assert.rejects(m.storedNairaPayer('ng-new','other'))
const originalFetch=globalThis.fetch
for(const [mismatch,legacy,providerError] of [[true,false],[false,false],[false,true],[false,true,'internal_error'],[false,true,'provider_unavailable'],[false,true,'unknown']]){
 const owner=providerError?'ng-error-'+providerError:legacy?'ng-old-bvn':mismatch?'ng-mismatch':'ng-return'
 allowNaira(owner)
 const start=await request(owner,basicNin)
 assert.equal(tokenPayload().id_number,undefined)
 await deliver(event(start,{fields:privateFields}))
 const original=job(start.body.jobId)
 assert.equal(original.status,'passed')
 assert.equal(original.bankProof,undefined)
 process.env.POCKET_NAIRA_ENROLLED_SELFIE='false'
 const input={action:'deposit-identity',...naira}
 assert.equal((await request(owner,input)).body.state,'unavailable')
 process.env.POCKET_NAIRA_ENROLLED_SELFIE='true'
 if(legacy){
  delete original.country
  const setup=async()=> (await request(owner,{action:'status'})).body.depositSetup
  assert.equal(await setup(),undefined)
  original.method='bvn'
  delete original.tierPolicy
  delete original.tier
  original.country='UG'
  assert.equal(await setup(),undefined)
  assert.equal((await request(owner,input)).body.state,'unavailable')
  delete original.country
  assert.equal(await setup(),'consent')
 }
 const id='job_'+String(++sequence).padStart(26,'0')
 let submissions=0
 globalThis.fetch=async(url,init)=>{
  if(!url.endsWith('/v3/biometric_kyc'))return originalFetch(url,init)
  submissions++
  assert.equal(url,'https://api.smileidentity.com/v3/biometric_kyc')
  assert.equal(init.redirect,'error')
  assert.equal(init.method,'POST')
  const wire=new Request(url,init)
  const fields=await wire.formData()
  assert.deepEqual([...fields.keys()].sort(),['consent','country','id_number','id_type','user_details'])
  assert.equal(fields.get('country'),'NG')
  assert.equal(fields.get('id_type'),'NIN_V2')
  assert.equal(fields.get('id_number'),naira.number)
  assert.equal(JSON.parse(fields.get('consent')).granted,true)
  assert.ok(JSON.parse(fields.get('user_details')).email)
  assert.ok(wire.headers.get('SmileID-Token'))
  return Response.json({status:'accepted',user_id:original.providerUserId,job_id:id},{status:202})
 }
 assert.equal((await request(owner,input)).body.state,'pending')
 assert.equal((await request(owner,{action:'deposit-identity-status'})).body.state,'pending')
 assert.equal(submissions,1)
 const form=state.calls.filter(c=>c.url.endsWith('/v3/token')).at(-1).init.body
 assert.equal(form.get('product'),'biometric_kyc')
 assert.deepEqual(Object.keys(tokenPayload()),['callback_url'])
 assert.equal(new URL(tokenPayload().callback_url).searchParams.get('deposit'),'1')
 assert.equal(form.get('user_id'),original.providerUserId)
 assert.equal(form.get('use_enrolled_image'),'true')
 assert.equal(form.get('allow_new_enroll'),null)
 const callbackUrl=new URL(tokenPayload().callback_url)
 const ev=event(start,{fields:privateFields,dob:mismatch?'1991-02-03':'1990-02-03'})
 ev.query=Object.fromEntries(callbackUrl.searchParams)
 ev.body.partner_params.internal_reference=ev.query.reference
 ev.headers['job-id']=id
 state.result.job_id=id
 if(providerError){
  ev.body.status='error'
  ev.body.reason=providerError
  ev.body.id_fields=null
  assert.equal((await deliver(ev)).code,409)
  state.result.status='error'
  assert.equal((await deliver(ev)).code,200)
  const entry=job(start.body.jobId)
  assert.equal(entry.bankAttempt.providerError,providerError)
  assert.equal(entry.bankAttempt.check,undefined)
  assert.equal(entry.bankProof,undefined)
  delete entry.bankAttempt.providerError
  assert.equal((await deliver(ev)).code,200)
  assert.equal(job(start.body.jobId).bankAttempt.providerError,providerError)
  const retryable=providerError!=='unknown'
  assert.equal((await request(owner,{action:'status'})).body.depositSetup,retryable?'consent':'unavailable')
  assert.equal((await request(owner,{action:'deposit-identity-status'})).body.state,retryable?'consent':'unavailable')
  if(retryable){
   const previous=job(start.body.jobId).bankAttempt.id
   assert.equal((await request(owner,input)).body.state,'pending')
   const retry=job(start.body.jobId).bankAttempt.id
   assert.notEqual(retry,previous)
   assert.equal((await request(owner,input)).body.state,'pending')
   assert.equal(submissions,2)
   assert.equal((await deliver(ev)).code,409)
   assert.equal(job(start.body.jobId).bankAttempt.id,retry)
   assert.ok(job(start.body.jobId).bankAttempt.check)
  }else assert.equal((await request(owner,input)).body.state,'unavailable')
  globalThis.fetch=originalFetch
  continue
 }
 assert.equal((await deliver({...ev,query:{...ev.query,proof:'0'.repeat(64)}})).code,409)
 assert.equal((await deliver(ev)).code,200)
 assert.equal((await deliver(ev)).code,200)
 const result=job(start.body.jobId)
 assert.equal(result.status,'passed')
 assert.equal(result.providerJobId,original.providerJobId)
 assert.equal(result.bankAttempt.check,undefined)
 assert.equal(result.bankProof?.stage,mismatch?undefined:'verified')
 if(mismatch)assert.equal((await request(owner,input)).body.state,'unavailable')
 if(!mismatch)assert.equal((await m.storedNairaPayer(owner,original.providerJobId)).number,naira.number)
 globalThis.fetch=originalFetch
}
console.log('PASS opt-in NIN binding, encrypted storage, enrolled-user binding, replay, mismatched identity and unchanged KYC.')
}
