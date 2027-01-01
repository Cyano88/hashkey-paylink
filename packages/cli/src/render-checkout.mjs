import {createHash, randomUUID} from 'node:crypto'
import {createInterface} from 'node:readline/promises'
import {safeError} from './safe-error.mjs'
import {keysApi,keyCommand} from './key-management.mjs'

const variable='HASHPAYLINK_API_KEY'
const fingerprint=value=>createHash('sha256').update(value===undefined?'absent':'value:'+value).digest('hex')
const currentKey=k=>!k.revokedAt&&Date.parse(k.expiresAt)>Date.now()

async function confirmTarget(plan){
 if(!process.stdin.isTTY||!process.stderr.isTTY)return false
 const prompt=createInterface({input:process.stdin,output:process.stderr})
 try{
  const answer=await prompt.question([
   'Hash PayLink production checkout',plan.projectId+' -> '+plan.target.service+' ('+plan.label+')',
   (plan.replace?'Replace ':'Set ')+variable+' on this service. This overrides inherited settings.',
   'Permissions: '+plan.scopes.join(', ')+'. Lifetime: '+plan.days+' days. No deployment.',
   'Type the Render service ID to approve: '
  ].join('\n'),{signal:AbortSignal.timeout(120000)})
  return answer===plan.target.service
 }finally{prompt.close()}
}

export async function prepareCheckout(options,{session,provider,vaultStore,fetcher}){
 const service=options.service
 if(options.project!==session.grant.projectId||!/^dev_[a-z0-9]{8,64}$/i.test(options.project)||
    !/^srv-[a-z0-9]{8,40}$/.test(service)||!options.backend)
  throw safeError('Check your approved app, Render service ID and --backend confirmation.')
 const scopes=['checkout:read']
 if(options['allow-create'])scopes.push('checkout:create')
 if(scopes.some(s=>!session.grant.scopes.includes(s)))throw safeError('Approve the required checkout permissions first.')
 const days=Number(options['expires-in-days']??30)
 if(!Number.isInteger(days)||days<1||days>30)throw safeError('Choose a lifetime from 1 to 30 days.')
 await keysApi({action:'list'},{session,fetcher})
 const target={provider:'render',service}
 const current=await provider.read(target)
 const replace=current.value!==undefined
 if(replace&&!options.replace)throw safeError('A service variable already exists. Review it before preparing with --replace.')
 const label=String(current.label||'').replace(/[^a-zA-Z0-9 ._-]/g,'').slice(0,80)
 const plan={kind:'render-checkout',id:randomUUID(),projectId:options.project,target,label,scopes,days,variable,replace,
  expected:fingerprint(current.value),state:'planned',expiresAt:new Date(Date.now()+900000).toISOString()}
 const vault=await vaultStore.read()??{keys:[],plans:[]}
 vault.plans=[...vault.plans.slice(-9),plan]
 await vaultStore.write(vault)
 const {expected,...summary}=plan
 return {ok:true,plan:summary,deploy:false,next:'Review in your own terminal with hashpaylink hosting apply --plan '+plan.id}
}

export async function applyCheckout(plan,options,{session,provider,vaultStore,fetcher,confirm=confirmTarget}){
 if(plan.target.provider!=='render'||!/^srv-[a-z0-9]{8,40}$/.test(plan.target.service)||plan.target.variable!==undefined||
    plan.variable!==variable||plan.projectId!==session.grant.projectId||
    !['checkout:read','checkout:read,checkout:create'].includes(plan.scopes.join(','))||
    plan.scopes.some(s=>!session.grant.scopes.includes(s)))throw safeError('Review a new checkout plan.')
 const operationId='render:'+plan.id
 const lookup=async()=> (await vaultStore.read()).keys.find(k=>k.projectId===plan.projectId&&k.operationId===operationId)
 let entry=await lookup()
 const read=()=>provider.read(plan.target)
 function check(value){
  if(entry&&value===entry.value)return
  if(plan.state==='applied'||fingerprint(value)!==plan.expected)throw safeError('Render changed. Review a new plan before continuing.')
 }
 const first=await read()
 check(first.value)
 if(!entry||first.value!==entry.value){
  if(options['no-interactive']||options.json||!await confirm(plan))throw safeError('Approval required in your own interactive terminal.')
  if(Date.parse(plan.expiresAt)<=Date.now())throw safeError('Plan expired. Prepare a new one.')
  check((await read()).value)
  if(!entry?.metadata){
   await keyCommand('keys create',{name:'Render '+plan.target.service,'idempotency-key':operationId,
    scopes:plan.scopes.join(','),'expires-in-days':String(plan.days)},
    {fetcher,vaultStore,sessionStore:{read:async()=>session}})
   entry=await lookup()
  }
 }
 const live=await keysApi({action:'list'},{session,fetcher})
 const key=live.keys.find(k=>k.id===entry?.metadata?.id&&currentKey(k))
 if(!key||!Array.isArray(key.scopes)||[...key.scopes].sort().join(',')!==[...plan.scopes].sort().join(','))
  throw safeError('Checkout key is inactive or its permissions changed.')
 const current=await read()
 check(current.value)
 if(current.value!==entry.value){
  if(Date.parse(plan.expiresAt)<=Date.now())throw safeError('Plan expired. Check the issued key before starting over.')
  try{await provider.write(plan.target,entry.value)}catch{
   // A lost response may follow a successful PUT. Reconcile without another write.
  }
 }
 if((await read()).value!==entry.value)throw safeError('Save unconfirmed. Retry this same plan or revoke the issued key in the portal.')
 const vault=await vaultStore.read()
 const saved=vault.plans.find(p=>p.id===plan.id)
 saved.state='applied'
 saved.keyId=key.id
 await vaultStore.write(vault)
 return {ok:true,verified:true,projectId:plan.projectId,service:plan.target.service,variable,keyId:key.id,
  expiresAt:key.expiresAt,deploymentTriggered:false,previousKeyRevoked:false}
}
