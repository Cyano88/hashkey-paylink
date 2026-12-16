import type {Request,Response} from 'express'
import {createPublicClient,http} from 'viem'
import {verifiedPrivyUser,readCircleLink,circleLinkKey} from '../privy-circle-link.js'
import {queryDurablePostgres} from '../render-durable-store.js'
import {baseDeposits} from './gateway-base-deposits.js'
import {cashReviewKey,cashSend} from './gateway-send.js'
import {multiJournal} from './gateway-multi-journal.mjs'
import {linkedSources,unifiedAccount} from './gateway-unified.js'

const journal=multiJournal(queryDurablePostgres)
const rpc=process.env.PRIVATE_RPC_URL?.trim()
const client=rpc?.startsWith('https://')?createPublicClient({transport:http(rpc,{retryCount:0,timeout:6000})}):null
let lastRun=0,running=false
export async function drainGatewayRecovery(){
 if(!client||running)return
 running=true
 try{
  const [chain,key,sends,deposits]=await Promise.allSettled([
   lastRun?Promise.resolve(8453):client.getChainId(),cashReviewKey(),journal.drain(client),baseDeposits.drain()
  ])
  if(key.status!=='fulfilled'||chain.status!=='fulfilled'||chain.value!==8453||sends.status!=='fulfilled'||deposits.status!=='fulfilled')throw Error()
  lastRun=Date.now()
  if(sends.value.deferred||sends.value.overdue)console.warn('[gateway] checking transfers',sends.value)
 }catch{console.warn('[gateway] recovery check deferred')}
 finally{running=false}
}
const ready=()=>Boolean(client&&Date.now()-lastRun<120000&&process.env.POCKET_GATEWAY_BASE_SEND!=='false')
export function gatewayReady(_req:Request,res:Response){
 res.setHeader('Cache-Control','no-store')
 return res.json({ready:ready(),network:'base',asset:'USDC'})
}
const defaults={identity:verifiedPrivyUser,deposit:baseDeposits.handle,send:cashSend,ready,
 async canDeposit(owner:string){
  const link=await readCircleLink(circleLinkKey(owner,'base','payment'))
  if(!client||!link||link.privyUserId!==owner||link.chain!=='base'||link.purpose!=='payment'||link.circleBlockchain!=='BASE')return false
  const code=await client.getCode({address:link.circleWalletAddress as `0x${string}`})
  return !!code&&code!=='0x'
 }}
export function gatewayReviewHandler(deps:Partial<typeof defaults>={}){
 const d={...defaults,...deps}
 return async(req:Request,res:Response)=>{
  res.setHeader('Cache-Control','private, no-store')
  const reject=(n:number,code:string)=>res.status(n).json({ok:false,code})
  if(req.method!=='POST')return reject(405,'unsupported')
  let owner:string
  try{owner=(await d.identity(req)).userId;if(!owner)return reject(401,'auth')}catch{return reject(401,'auth')}
  const b=req.body,action=b?.action
  if(typeof action!=='string'||Array.isArray(b))return reject(400,'invalid')
  try{
   if(action==='cash-balance'){
    const {sources}=await linkedSources(owner)
    return res.json({ok:true,reviewOnly:true,owner,sources,account:await unifiedAccount(sources)})
   }
   const deposit=['deposit-active','deposit-status','deposit-review','deposit-confirm'].includes(action)
   if(!deposit&&!['send-status','send-balance','send-review','send-max','send-confirm'].includes(action))return reject(400,'unsupported')
   if(!['deposit-active','deposit-status','send-status','send-balance'].includes(action)){
    if(!d.ready())return reject(503,'unavailable')
    if(deposit&&(process.env.POCKET_GATEWAY_BASE_DEPOSIT==='false'||!await d.canDeposit(owner)))return reject(409,'wallet')
   }
   const result=deposit?await d.deposit(owner,b):await d.send(owner,b)
   return res.json({ok:true,route:deposit?'base-deposit':'cash-send',...result})
  }catch{return reject(503,'unavailable')}
 }
}
