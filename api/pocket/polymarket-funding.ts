import {polygonCalls} from '../../src/pocket/lib/polygonPredict.js'
import {polygonQuote,polygonSettlement,polygonBalance,polygonAccount} from './polymarket-polygon.js'
import {wrapCandidate,wrapTransaction,verifiedWrap} from './polymarket-funding-wrap.js'
import {matchedHistory,fundingMatch} from './polymarket-funding-match.js'
import {randomUUID} from 'node:crypto'
import {encodeFunctionData,parseAbi,erc20Abi,getAddress,type Address,type Hex} from 'viem'
import {readDurableJson,mutateDurableJson} from '../render-durable-store.js'
import {consumePocketPaymentApproval} from './payment-security.js'
import {quoteDetails,base,cashDependencies,bridgeRequest} from './polymarket-cash.js'
import {createMarketWallet} from './polymarket-wallet.js'
import {followMarketDelivery,bridgePage,confirmedReceipt,creditCandidate,verifyMovement,type FundingRoute} from './polymarket-funding-proof.js'

type State='review'|'issuing'|'approval'|'sent'|'cancelled'|'failed'|'credited'
type Intent=FundingRoute & {polygon?:boolean;debited?:string;id:string;state:State;walletId:string;feeUsdUnits?:string;minimumUnits?:string;estimate:string;expires:number;challenge?:string;source?:Hex;sourceTime?:number;sourceBlock?:string;bridgeId?:Hex;observedCredit?:Hex;destination?:Hex;creditedAt?:number;credited?:string;checkAfter?:number}
type Store={current?:Intent;history:Intent[]}
type Session={chain:'base'|'polygon';walletId:string;walletAddress:Address;userToken:string}
const key=(id:string)=>'pocket:polymarket:funding:'+id
const validAmount=(v:unknown):v is string=>typeof v==='string'&&/^[1-9]\d{0,17}$/.test(v)
const abi=parseAbi(['function executeBatch((address target,uint256 value,bytes data)[] calls)'])
export function fundingBatch(route:FundingRoute & {polygon?:boolean;minimumUnits?:string;expires?:number}){
  if(route.polygon){
   const calls=polygonCalls(true,{...route,minimumUnits:route.minimumUnits!,expires:route.expires!})
   return encodeFunctionData({abi,functionName:'executeBatch',args:[calls.map(c=>({...c,value:0n}))]})
  }
  const data=encodeFunctionData({abi:erc20Abi,functionName:'transfer',args:[route.target,BigInt(route.amount)]})
  return encodeFunctionData({abi,functionName:'executeBatch',args:[[{target:getAddress(base.token),value:0n,data}]]})
}
const circle=()=>import('../circle-solana-email.js')
const defaults={
  ...cashDependencies, now:Date.now,
  read:(id:string)=>readDurableJson<Store>(key(id)),
  update:(id:string,fn:(s:Store)=>Store)=>mutateDurableJson<Store>(key(id),s=>fn(s??{history:[]})),
  destination:(id:string)=>createMarketWallet().fundingDestination(id),
  balance:async(a:string)=>(await circle()).gatewayBaseUsdcBalance(a,'base'),
  approve:consumePocketPaymentApproval,
  create:async(input:Session&{idempotencyKey:string;refId:string;callData:string;beforeIssue:()=>Promise<void>})=>
    (await circle()).createCircleGasStationEvmChallenge(input),
  inspect:async(input:Session&{challengeId:string;depositRef:string})=>(await circle()).readCircleEvmChallenge({...input,depositCheck:true}),
  recover:async(input:Session&{refId:string})=>(await circle()).recoverCircleNativeSendChallenge(input),
  // Inclusion is sufficient to begin looking for delivery, never for final credit.
  receipt:(leg:'source'|'credit',tx:Hex)=>confirmedReceipt(leg,tx,true),page:bridgePage,
  wrapTransaction,linked:fundingMatch,
}
function check(v:unknown):asserts v{if(!v)throw Error('Recheck funding')}
function presentFunding(r:Intent,now:number){
  return {...(r.polygon?{polygon:true,debitedUnits:r.debited}:{}),id:r.id,state:r.state,amountUnits:r.amount,estimatedReceiveUnits:r.estimate,...(r.feeUsdUnits&&{feeUsdUnits:r.feeUsdUnits}),...(r.minimumUnits&&{minimumUnits:r.minimumUnits}),expires:r.expires,
    ...(r.state==='sent'&&r.checkAfter!==undefined&&{retryAfterMs:Math.max(0,r.checkAfter-now)}),
    ...(r.state==='approval'&&{challengeId:r.challenge}),
    ...(r.state==='credited'&&{at:r.creditedAt,creditedUnits:r.credited,txHash:r.destination,sourceHash:r.source,matchKind:"reconciled"})}
}
export function createFunding(overrides:Partial<typeof defaults>={}){
  const d={...defaults,...overrides}
  const view=(r:Intent)=>presentFunding(r,d.now())
  async function account(user:string,polygon=false){
    if(polygon)return polygonAccount(user)
    const l=await d.link(user)
    check(l?.privyUserId===user&&l.chain==='base'&&l.purpose==='payment'&&l.circleBlockchain==='BASE'&&l.circleWalletId)
    return {walletId:l.circleWalletId,wallet:getAddress(l.circleWalletAddress)}
  }
  async function change(user:string,r:Intent,patch:Partial<Intent>){
    const s=await d.update(user,s=>{
      check(s.current?.id===r.id&&s.current.state===r.state)
      return {...s,current:{...s.current,...patch}}
    })
    if(patch.state==='credited'&&s.current&&d.update===defaults.update){
      const saved=s.current
      void import('./polymarket-activity.js').then(m=>m.notifyMarketCredit(user,'fund',saved)).catch(()=>{})
    }
    return s.current!
  }
  async function prepare(user:string,amount:string,polygon=false){
    check(validAmount(amount))
    // Only independent reads overlap. Keep deposit creation behind balance and pending checks.
    const [minimum,{wallet,walletId},prior]=await Promise.all([polygon?1:d.baseMinimum(),account(user,polygon),d.read(user)])
    check(BigInt(amount)>=BigInt(Math.ceil(minimum*1e6)))
    const active=prior?.current
    if(active&&['issuing','approval','sent'].includes(active.state))return view(active)
    check(await (polygon?polygonBalance(wallet):d.balance(wallet))>=BigInt(amount))
    if(polygon){
      const market=await d.deriveMarketWallet(await d.marketOwner(user))
      const quote=await polygonQuote(true,amount)
      const intent:Intent={...quote,id:randomUUID(),state:'review',amount,wallet,walletId,market,target:market}
      fundingBatch(intent)
      const stored=await d.update(user,s=>{
        const r=s.current
        check(!r||['review','cancelled','failed','credited'].includes(r.state))
        return {current:intent,history:r&&r.state!=='review'?[r,...s.history]:s.history}
      })
      return view(stored.current!)
    }
    const {market,target}=await d.destination(user)
    check(target!==wallet&&target!==market)
    const [q,initial]=await Promise.all([d.quote(bridgeRequest('fund',amount,{base:wallet,market})),d.page(target)])
    const history=prior?.history??[]
    check(matchedHistory(initial,{market,target,wallet,amount},active?.state==='credited'?[active,...history]:history))
    check(validAmount(q?.estToTokenBaseUnit)&&typeof q.quoteId==='string'&&q.quoteId.trim())
    const intent:Intent={id:randomUUID(),state:'review',amount,estimate:q.estToTokenBaseUnit,...quoteDetails(q),
      wallet,walletId,market,target,expires:d.now()+30000}
    const s=await d.update(user,s=>{
      const r=s.current
      if(r&&['issuing','approval','sent'].includes(r.state))return s
      return {current:intent,history:r&&r.state!=='review'?[r,...s.history]:s.history}
    })
    return view(s.current!)
  }
  // Recheck a dismissed sheet without creating a second Circle request.
  async function revisit(user:string,id:string,userToken:string,proof?:string,expires?:string,allowPolygon=false){
    const r=(await d.read(user))?.current
    check(userToken&&r?.id===id&&(!r.polygon||allowPolygon))
    const safe=()=>{const {challengeId:_,...rest}=view(r);return rest}
    if(r.state!=='approval'||!r.challenge)return safe()
    const {wallet,walletId}=await account(user,r.polygon)
    check(wallet===r.wallet&&walletId===r.walletId&&await d.deriveMarketWallet(await d.marketOwner(user))===r.market)
    const result=await d.inspect({chain:r.polygon?'polygon':'base',walletId,walletAddress:wallet,userToken,challengeId:r.challenge,depositRef:'pocket:poly-fund:'+id})
    if(result.status==='failed'&&'notSubmitted' in result&&result.notSubmitted){
      return view(await change(user,r,{state:result.approvalOutcome==='cancelled'?'cancelled':'failed'}))
    }
    if(result.status!=='awaiting_approval'||('txHash' in result&&result.txHash))return safe()
    // The router cannot execute after the batch deadline. Never refresh an old signature.
    if(r.polygon&&r.expires<=d.now()+5000)return safe()
    if(proof!==undefined){
      check(proof&&String(r.expires)===expires&&r.expires>d.now()&&await (r.polygon?polygonBalance(wallet):d.balance(wallet))>=BigInt(r.amount)&&await d.approve(proof,user))
      const current=(await d.read(user))?.current
      check(current?.id===id&&current.state==='approval'&&current.challenge===r.challenge&&current.expires===r.expires&&current.expires>d.now())
      return view(current)
    }
    let current=r
    if(!r.polygon&&r.expires<=d.now()+5000){
      const q=await d.quote(bridgeRequest('fund',r.amount,{base:wallet,market:r.market}))
      check(validAmount(q?.estToTokenBaseUnit)&&typeof q.quoteId==='string'&&q.quoteId.trim())
      const details=quoteDetails(q)
      check(details.feeUsdUnits&&details.minimumUnits)
      current=await change(user,r,{...details,estimate:q.estToTokenBaseUnit,expires:d.now()+30000})
    }
    return {...view({...current,state:'review'}),challengeId:undefined}
  }
  async function confirm(user:string,id:string,userToken:string,proof:string,polygon=false){
    const r=(await d.read(user))?.current
    check(r?.id===id&&!!r.polygon===polygon)
    if(r.state!=='review'){const {challengeId:_,...result}=view(r);return result}
    check(userToken&&proof&&r.expires>d.now())
    const [{wallet,walletId},owner]=await Promise.all([account(user,r.polygon),d.marketOwner(user)])
    check(wallet===r.wallet&&walletId===r.walletId)
    const [market,balance]=await Promise.all([d.deriveMarketWallet(owner),r.polygon?polygonBalance(wallet):d.balance(wallet)])
    check(market===r.market&&balance>=BigInt(r.amount)&&r.expires>d.now())
    check(await d.approve(proof,user))
    let reserved=false
    try{
      const result=await d.create({chain:r.polygon?'polygon':'base',userToken,walletId,walletAddress:wallet,callData:fundingBatch(r),
        refId:'pocket:poly-fund:'+id,idempotencyKey:id,beforeIssue:async()=>{
          check(r.expires>d.now())
          await change(user,r,{state:'issuing'})
          reserved=true
        }})
      check(reserved&&result.challengeId)
      return view(await change(user,{...r,state:'issuing'},{state:'approval',challenge:result.challengeId}))
    }catch(e){
      if(!reserved)throw e
      return view({...r,state:'issuing'})
    }
  }
  async function status(user:string,userToken:string,onlySentId?:string,onCredit?:()=>void,expectedId?:string){

    let r=(await d.read(user))?.current
    if(!r||expectedId&&r.id!==expectedId||onlySentId&&(r.state!=='sent'||r.id!==onlySentId))return null
    if(!['issuing','approval','sent'].includes(r.state)||(r.checkAfter??0)>d.now())return view(r)
    const state=r.state
    const s=await d.update(user,s=>{
      check(s.current?.id===r!.id&&s.current.state===state&&(s.current.checkAfter??0)<=d.now())
      return {...s,current:{...s.current,checkAfter:d.now()+(state==='sent'?15000:4000)}}
    })
    r=s.current!
    if(state!=='sent'){
      const session:Session={chain:r.polygon?'polygon':'base',userToken,walletId:r.walletId,walletAddress:r.wallet}
      if(!r.challenge){
        const challenge=await d.recover({...session,refId:'pocket:poly-fund:'+r.id})
        if(!challenge)return view(r)
        r=await change(user,r,{state:'approval',challenge})
      }
      const result=await d.inspect({...session,challengeId:r.challenge!,depositRef:'pocket:poly-fund:'+r.id})
      if(result.status==='awaiting_approval')return {...view(r),awaitingApproval:true}
      if(result.status==='failed'&&'notSubmitted' in result&&result.notSubmitted){
        return view(await change(user,r,{state:result.approvalOutcome==='cancelled'?'cancelled':'failed'}))
      }
      if(!('txHash' in result)||!result.txHash||!/^0x[0-9a-f]{64}$/i.test(result.txHash))return view(r)
      const source=result.txHash as Hex
      if(r.polygon){
        const result=await d.receipt('credit',source)
        if(!result||result.provisional)return view(r)
        if(result.receipt.status==='reverted')return view(await change(user,r,{state:'failed',source}))
        check(!s.history.some(old=>old.source?.toLowerCase()===source.toLowerCase()))
        const receipt=polygonSettlement(true,{...r,minimumUnits:r.minimumUnits!},source,result.receipt)
        return view(await change(user,r,{...receipt,state:'credited',source,destination:source,creditedAt:result.time}))
      }
      const proof=await d.receipt('source',source)
      if(!proof||typeof proof.receipt.blockNumber!=='bigint'||!verifyMovement(proof.receipt,source,r,'source'))return view(r)
      r=await change(user,r,{state:'sent',source,sourceTime:proof.time,sourceBlock:String(proof.receipt.blockNumber),checkAfter:d.now()+4500})
    }
    const page=await d.page(r.target)
    const direct=creditCandidate(page,r,r.sourceTime!)
    const wrap=direct?undefined:wrapCandidate(page,r,r.sourceTime!)
    if(wrap&&!matchedHistory(page,r,s.history,wrap.bridgeId,true))return view(r)
    const destination=direct??(wrap?(r.observedCredit??await d.wrapTransaction(r,wrap.time,wrap.units)):undefined)
    if(!destination||!r.sourceBlock||!r.source||!r.sourceTime||
       s.history.some(old=>old.destination?.toLowerCase()===destination.toLowerCase()||old.source?.toLowerCase()===r!.source!.toLowerCase()))return view(r)
    const proof=await d.receipt('credit',destination)
    const credited=proof&&verifyMovement(proof.receipt,destination,r,'credit')
    if(!credited||!proof||proof.time<r.sourceTime)return view(r)
    if(wrap&&(Math.abs(proof.time-wrap.time)>180000||!verifiedWrap(proof.receipt,destination,r,wrap.units)))return view(r)
    // A safe transfer into this wallet is a refresh signal only. Never add its amount to the balance.
    const evidence={source:r.source,block:BigInt(r.sourceBlock),time:r.sourceTime,destinationTime:proof.time}
    if(!r.observedCredit)r=await change(user,r,{observedCredit:destination,checkAfter:d.now()+15000})
    onCredit?.()
    if(r.observedCredit!==destination||!matchedHistory(page,r,s.history,wrap?.bridgeId??destination,!!wrap))return view(r)
    const match=await d.linked(r,evidence,s.history)
    if(match==='moved'){
      const moved=await d.receipt('source',evidence.source)
      if(moved&&verifyMovement(moved.receipt,evidence.source,r,'source')&&moved.receipt.blockNumber!==evidence.block){
        r=await change(user,r,{sourceBlock:String(moved.receipt.blockNumber),sourceTime:moved.time,observedCredit:undefined})
      }
      return view(r)
    }
    if(match==='received'){
      // Response-only evidence. Leave the durable state sent until the safe head catches up.
      const id=r.id
      if(!onlySentId&&d.update===defaults.update)followMarketDelivery(id,()=>status(user,'',id))
      return {...view(r),delivery:{at:proof.time,creditedUnits:credited,txHash:destination,sourceHash:r.source}}
    }
    if(match!==true)return view(r)
    return view(await change(user,r,{state:'credited',creditedAt:proof.time,destination,credited,...(wrap&&{bridgeId:wrap.bridgeId})}))
  }
  // Read-only from the wallet's perspective. Never recover, create or reopen a Circle approval here.
  async function progress(user:string,market:Address){
    const current=(await d.read(user))?.current
    if(!current||current.market!==market||current.state!=='sent')return {pending:false}
    if((current.checkAfter??0)<=d.now()){
      // Continue receipt matching after the safe credit signal. The next read can resume after a restart.
      await new Promise<void>(resolve=>{
        void status(user,'',current.id,resolve).then(()=>resolve(),()=>resolve())
      })
    }
    const latest=(await d.read(user))?.current
    if(!latest||latest.id!==current.id||latest.market!==market)return {pending:false}
    return {pending:latest.state==='sent',refresh:!!latest.observedCredit||latest.state==='credited'}
  }
  async function pending(user:string,a:{market:Address;base:Address;polygonWallet?:Address}){
    const j=(await d.read(user))?.current
    if(!j||!['issuing','approval','sent'].includes(j.state))return null
    check(j.wallet===(j.polygon?a.polygonWallet:a.base)&&j.market===a.market)
    const {challengeId:_,...safe}=view(j)
    return safe
  }
  return {prepare,confirm,status,progress,pending,revisit}
}
