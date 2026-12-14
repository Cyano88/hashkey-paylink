// Synthetic browser fixtures only. No provider calls or real identity documents.
const fixtureFetch=window.fetch;
const appDemo=new URLSearchParams(location.search).has('appDemo');
if(appDemo){
 projects[0].accountType='business';
 projects[1]={...projects[1],accountType:'business',name:'Seller demo',networks:[],defaultNetwork:'arc',recipients:{},builderProfileId:'business_'+projects[0].id,capabilities:['marketplace_payments']};
}
let application=null;
let verification={status:'not_started',revision:0,required:true,documents:[]};
if(new URLSearchParams(location.search).has('verification')) projects[0].businessVerification=verification;
window.fetch=async(path,options={})=>{
 const url=new URL(String(path),location.origin);
 const removalMode=new URLSearchParams(location.search).has('closeApp')?'closed':'deleted';
 if(url.searchParams.get('resource')==='removal')return Response.json({ok:true,review:{allowed:!new URLSearchParams(location.search).has('removeBlocked'),mode:removalMode,blockingReason:'A bank payout or refund is still unresolved.',pending:0,history:removalMode==='closed'?1:0}});
 if(options.method==='POST'&&typeof options.body==='string'&&JSON.parse(options.body).action==='remove-app'){
  const body=JSON.parse(options.body);window.__portalWrites.push(body);
  if(new URLSearchParams(location.search).has('removeFail'))return Response.json({ok:false,error:'A payment started before removal. Please check again.'},{status:409});
  projects=removalMode==='deleted'?projects.filter(p=>p.id!==body.projectId):projects.map(p=>p.id===body.projectId?{...p,operationalStatus:'suspended',removal:{status:'closed',at:new Date().toISOString()}}:p);
  return Response.json({ok:true,removed:true,mode:removalMode});
 }
 if(appDemo&&url.searchParams.get('resource')==='team')return Response.json({ok:true,projects:projects.map(({id,name})=>({id,name,owner:true,members:[]}))})
 if(url.searchParams.get('resource')==='payment-totals')return Response.json({ok:true,orders:url.searchParams.get('projectId')===projects[1]?.id?2:4,paidUsd:'12.02',volume:[{asset:'USDC',amount:'4.510012'},{asset:'USDT',amount:'7.5'},{asset:'NVDAx',amount:'0.00005'}],incomplete:true})
 if(url.searchParams.get('resource')==='payments'){
  if(new URLSearchParams(location.search).has('activityFail'))return Response.json({ok:false,error:'Synthetic activity unavailable'},{status:503});
  const reference=url.searchParams.get('recordId');
  const payments=['paid','pending','expired','unknown'].map((status,i)=>({recordId:'pmf_example'+i,product:'funding',amount:'10',asset:'USDC',status,note:status==='paid'?'Account funded.':'Synthetic '+status,createdAt:new Date(Date.UTC(2026,9,27-i)).toISOString(),updatedAt:'2026-10-27T12:00:00Z',transactions:[],events:[]})).filter(p=>!reference||p.recordId===reference);
  return Response.json({ok:true,payments,nextCursor:null,coverage:'Synthetic payments'});
 }
 if(url.pathname==='/api/developer-verification/documents'){
  const slot=url.searchParams.get('slot');
  verification={...verification,status:'draft',revision:verification.revision+1,documents:[...verification.documents.filter(d=>d.slot!==slot),{id:crypto.randomUUID(),slot,name:options.body.name,mime:options.body.type,size:options.body.size,uploadedAt:new Date().toISOString(),sha256:'fixture'}]};
  return Response.json({ok:true,verification});
 }
 if(options.method==='POST'){
  const body=JSON.parse(options.body);
  if(appDemo&&new URLSearchParams(location.search).has('pending')){verification.status='submitted';application={companyName:'Example Limited'}}
  if(appDemo&&new URLSearchParams(location.search).has('approved')){
    verification.status='approved';application={companyName:'Example Limited'};
  }
  if(body.action==='verification-request-change'&&['approved','submitted'].includes(verification.status)){
    verification={...verification,revision:verification.revision+1,changeRequest:{area:body.area,requestedAt:new Date().toISOString()}}
    return Response.json({ok:true,verification})
  }
  if(body.action==='verification-read')return Response.json({ok:true,verification,application});
  if(['verification-save','verification-submit'].includes(body.action)){
   application=body.application;
   verification={...verification,revision:verification.revision+1,status:body.action==='verification-submit'?'submitted':'draft'};
   projects[0].businessVerification=verification;
   return Response.json({ok:true,verification});
  }
 }
 return fixtureFetch(path,options);
};
