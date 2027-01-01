import {cashPriority} from './cash-review-priority.js'
import {verifyBankUser as verifyGatewayUser} from './bank-auth.js'
import {fastEnabled} from './gateway-fast-base.js'
import type {Request,Response} from 'express'
import {createPublicClient,http} from 'viem'
import {verifiedPrivyUser,readCircleLink,circleLinkKey} from '../privy-circle-link.js'
import {queryDurablePostgres} from '../render-durable-store.js'
import {baseDeposits} from './gateway-base-deposits.js'
import {solanaDelivery} from './gateway-solana-delivery.mjs'
import {cashReviewKey,cashSend} from './gateway-send.js'
import {multiJournal} from './gateway-multi-journal.mjs'
import {linkedSources,unifiedAccount} from './gateway-unified.js'

import {notifyCashOwner} from './gateway-cash-dispatch.js'
const journal=multiJournal(queryDurablePostgres,notifyCashOwner)
const rpc=process.env.PRIVATE_RPC_URL?.trim()
const client=rpc?.startsWith('https://')?createPublicClient({transport:http(rpc,{retryCount:0,timeout:6000})}):null
const arcClient=createPublicClient({transport:http(process.env.PRIVATE_RPC_URL_ARC_MAINNET?.trim()||'https://rpc.mainnet.arc.io',{retryCount:0,timeout:5000})})
const arcEnabled=()=>process.env.POCKET_GATEWAY_ARC_DEPOSIT==='true'
let lastRun=0,running=false
export async function drainGatewayRecovery(){
 if(running)return
 running=true
 try{
  if(!client){await baseDeposits.drain();return}
  const [chain,key,sends,deposits]=await Promise.allSettled([
   lastRun?Promise.resolve(8453):client.getChainId(),cashReviewKey(),journal.drain(client,arcClient),baseDeposits.drain()
  ])
  if(key.status!=='fulfilled'||chain.status!=='fulfilled'||chain.value!==8453||sends.status!=='fulfilled'||deposits.status!=='fulfilled')throw Error()
  lastRun=Date.now()
  if(process.env.POCKET_SERVICE_CASH_OWNER_SHA256||process.env.POCKET_SERVICE_CASH_RECOVERY==='true'||sends.value.funded){
   void import('./gateway-service-payment.js').then(m=>m.recoverServiceBills()).catch(()=>console.warn('[gateway] bill recovery deferred'))
  }
  if(sends.value.deferred||sends.value.overdue)console.warn('[gateway] checking transfers',sends.value)
 }catch{console.warn('[gateway] recovery check deferred')}
 finally{running=false}
}
const ready=()=>Boolean(client&&Date.now()-lastRun<120000&&process.env.POCKET_GATEWAY_BASE_SEND!=='false')
export function bankGatewayRuntime(){
 return {journal,clients:{base:client,arc:arcClient},ready:ready(),arcEnabled:arcEnabled()}
}
export function gatewayReady(_req:Request,res:Response){
 res.setHeader('Cache-Control','no-store')
 return res.json({ready:ready(),network:'base',asset:'USDC',arcDeposit:ready()&&arcEnabled(),fastBase:ready()&&fastEnabled()})
}
const defaults={identity:(req:Request,onVerifiedToken?:(owner:string)=>void)=>typeof req.body?.action==='string'&&/^(?:(?:arc-)?deposit-(?:active|review|confirm|status)|send-(?:balance|max|review|confirm|status))$/.test(req.body.action)
 ? verifyGatewayUser(req,onVerifiedToken):verifiedPrivyUser(req),deposit:baseDeposits.handle,send:cashSend,ready,
 async canDeposit(owner:string,chain:'base'|'arc'='base'){
  const link=await readCircleLink(circleLinkKey(owner,chain,'payment'))
  if(!client||!link||link.privyUserId!==owner||link.chain!==chain||link.purpose!=='payment'||link.circleBlockchain!==chain.toUpperCase())return false
  const rpc=chain==='arc'?arcClient:client
  const [network,code]=await Promise.all([
   chain==='arc'?rpc.getChainId():null,
   rpc.getCode({address:link.circleWalletAddress as `0x${string}`})
  ])
  if(chain==='arc'&&network!==5042)return false
  return !!code&&code!=='0x'
 }}
export async function canFundBaseEarn(owner:string){
 if(!ready()||(!fastEnabled()&&process.env.POCKET_GATEWAY_BASE_DEPOSIT==='false'))return false
 const [wallet,active]=await Promise.all([defaults.canDeposit(owner,'base'),baseDeposits.handle(owner,{action:'deposit-active'})])
 return wallet&&active.state==='idle'
}
export async function canFundArcCash(owner:string){
 if(!ready()||!arcEnabled())return false
 const [wallet,active]=await Promise.all([defaults.canDeposit(owner,'arc'),baseDeposits.handle(owner,{action:'deposit-active'})])
 return wallet&&active.state==='idle'
}
export function gatewayReviewHandler(deps:Partial<typeof defaults>={}){
 const d={...defaults,...deps}
 return async(req:Request,res:Response)=>{
  res.setHeader('Cache-Control','private, no-store')
  const reject=(n:number,code:string)=>res.status(n).json({ok:false,code})
  if(req.method!=='POST')return reject(405,'unsupported')
  const requestStart=Date.now(),cpuStart=process.cpuUsage()
  let owner:string
  const arc=typeof req.body?.action==='string'&&req.body.action.startsWith('arc-deposit-')
  const b=arc?{...req.body,action:req.body.action.slice(4)}:req.body,action=b?.action
  // No sessions, profile data or route results are shared across requests.
  let route:{owner:string;result:Promise<boolean|null>}|undefined
  const routeCheck=async(id:string)=>{
   if(b.fast===true){
    const [baseReady,arcReady]=await Promise.all([d.canDeposit(id,'base'),d.canDeposit(id,'arc')])
    return baseReady&&arcReady
   }
   return d.canDeposit(id,arc?'arc':'base')
  }
  const routeAllowed=()=>b.fast!==undefined
   ? b.fast===true&&fastEnabled()&&!arc&&action==='deposit-review'
   : arc||action!=='deposit-review'||process.env.POCKET_GATEWAY_BASE_DEPOSIT!=='false'
  let unlock:((allowed:boolean)=>void)|undefined
  let preview:Promise<{value:Awaited<ReturnType<typeof d.deposit>>}|{error:unknown}>|undefined
  const startReads=(id:string)=>{
   if(!['deposit-active','deposit-review','deposit-confirm'].includes(action)||Array.isArray(b))return
   cashPriority.begin()
   if(action==='deposit-active'||!d.ready()||arc&&!arcEnabled())return
   if(!routeAllowed())return
   if(route)return
   const result=routeCheck(id).catch(()=>null)
   route={owner:id,result}
   if(action==='deposit-review'&&b.fast===true&&!arc){
    // Request-local gate. Start read-only pricing after verified JWT and both
    // wallet checks. Capture early failures until the profile verdict arrives.
    let refused=false
    const gate=new Promise<boolean>(resolve=>{unlock=allowed=>{refused=!allowed;resolve(allowed)}})
    preview=result.then(async allowed=>{
     if(refused||!allowed||req.aborted||res.destroyed)throw Error('Review unavailable')
     return {value:await d.deposit(id,b,'base',gate)}
    }).catch((error:unknown)=>({error}))
   }
  }
  try{
   owner=(await d.identity(req,startReads)).userId
   if(!owner||route&&route.owner!==owner){unlock?.(false);return reject(401,'auth')}
  }catch(error){
   unlock?.(false)
   const e=error as {status?:number;statusCode?:number;code?:string;name?:string;response?:{status?:number}}
   const status=e?.status??e?.statusCode??e?.response?.status
   if(status===429||Number(status)>=500||e?.name==='TimeoutError'||['ETIMEDOUT','ECONNRESET','EAI_AGAIN'].includes(e?.code??''))return reject(503,'unavailable')
   return reject(401,'auth')
  }
  const authenticatedAt=Date.now()
  if(arc&&!arcEnabled()&&!['deposit-status','deposit-active'].includes(action))return reject(503,'unavailable')
  if(typeof action!=='string'||Array.isArray(b))return reject(400,'invalid')
  try{
   if(action==='cash-balance'){
    const {sources}=await linkedSources(owner)
    return res.json({ok:true,reviewOnly:true,owner,sources,account:await unifiedAccount(sources)})
   }
   const deposit=['deposit-active','deposit-status','deposit-review','deposit-confirm'].includes(action)
   if(!deposit&&!['send-status','send-balance','send-review','send-max','send-confirm'].includes(action))return reject(400,'unsupported')
   if(!deposit&&b.sourceChain==='arc'&&action!=='send-status'&&!arcEnabled())return reject(503,'unavailable')
   if(!['deposit-active','deposit-status','send-status','send-balance'].includes(action)){
    if(!d.ready())return reject(503,'unavailable')
    if(!routeAllowed())return reject(409,'wallet')
    if(deposit){
     const allowed=await (route?.result??routeCheck(owner))
     if(allowed===null)return reject(503,'unavailable')
     if(!allowed)return reject(409,'wallet')
    }
   }
   if(!deposit&&b.destinationChain==='arc'&&!arcEnabled())return reject(503,'unavailable')
   const checkedAt=Date.now()
   let followupMs=0
   unlock?.(!req.aborted&&!res.destroyed)
   const prepared=await preview
   if(prepared&&'error' in prepared)throw prepared.error
   let result=prepared?prepared.value:deposit?await d.deposit(owner,b,arc?'arc':'base'):await d.send(owner,b)
   // The first post-approval check can race Circle indexing. Fold one normal
   // status poll into this authenticated request. Never retry a confirmation.
   const retryMs='retryMs' in result&&typeof result.retryMs==='number'?result.retryMs:2000
   if(action==='deposit-status'&&b.afterApproval===true&&retryMs<=2000&&'id' in result&&result.id===b.id&&
      (result.state==='approval'||result.state==='settling')&&!('unsigned' in result)&&
      Date.now()-requestStart<5000&&!req.aborted&&!res.destroyed){
    const followupStart=Date.now()
    await new Promise(resolve=>setTimeout(resolve,result.state==='settling'?Math.max(1000,retryMs)+100:1000))
    if(!req.aborted&&!res.destroyed){
     const status={action:'deposit-status',id:b.id,userToken:b.userToken}
     result=await d.deposit(owner,status,arc?'arc':'base')
     followupMs=Date.now()-followupStart
    }
   }
   if(action==='send-confirm'||action==='send-status'){
    console.info('[gateway] send timing',action,result.state,'authMs',authenticatedAt-requestStart,'operationMs',Date.now()-checkedAt)
   }
   if(deposit&&Date.now()-requestStart>=1000){
    const cpu=process.cpuUsage(cpuStart)
    console.info('[gateway] slow deposit',action,arc?'arc':'base','authMs',authenticatedAt-requestStart,'routeMs',checkedAt-authenticatedAt,'operationMs',Date.now()-checkedAt,'followupMs',followupMs,'processCpuMs',Math.round((cpu.user+cpu.system)/1000))
   }
   if(action==='send-balance')return res.json({ok:true,route:'cash-send',...result,...(!arcEnabled()?{arcAvailable:false}:{}),
    destinations:['base',...(arcEnabled()&&d.ready()?['arc']:[]),...(solanaDelivery&&d.ready()?['solana']:[])]})
   if(deposit&&action==='deposit-review'&&b.fast===true&&result.state==='review'){
    const elapsed=Math.max(0,Date.now()-requestStart)
    return res.json({ok:true,route:'base-deposit',...result,reviewElapsedMs:elapsed})
   }
   return res.json({ok:true,route:deposit?(arc?'arc-deposit':'base-deposit'):'cash-send',...result})
  }catch(error){
   if(action==='deposit-review'&&b.fast===true&&error instanceof Error&&'code' in error&&error.code==='ARC_DEPOSIT_PENDING')return reject(409,'arc-pending')
   if(action==='deposit-review'&&b.fast===true&&error instanceof Error&&'code' in error&&error.code==='DEPOSIT_FEE_UNSTABLE')return reject(503,'fee-unstable')
   if(action==='send-confirm'&&typeof b.payment==='string'&&error instanceof Error&&
      'unsubmittedPayment' in error&&error.unsubmittedPayment===b.payment){
    return res.json({ok:true,route:'cash-send',state:'not-submitted',payment:b.payment,reason:'reason' in error&&error.reason==='fee'?'fee':'review'})
   }
   if(action==='send-confirm')console.warn('[gateway] cash send response uncertain')
   return reject(503,'unavailable')
  }finally{unlock?.(false)}
 }
}

export async function nairaFundingWallet(owner:string){
 if(!ready()||!arcEnabled()||!fastEnabled())return null
 const [a,b,pending]=await Promise.all([defaults.canDeposit(owner,'base'),defaults.canDeposit(owner,'arc'),baseDeposits.handle(owner,{action:'deposit-active'})])
 if(!a||!b||pending.state!=='idle')return null
 const link=await readCircleLink(circleLinkKey(owner,'base','payment'))
 return link?.privyUserId===owner&&link.chain==='base'&&link.purpose==='payment'&&link.circleBlockchain==='BASE'?link.circleWalletAddress:null
}
