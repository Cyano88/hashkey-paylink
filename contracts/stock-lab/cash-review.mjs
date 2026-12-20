import {attachEligibility,eligibilityData} from './eligibility.mjs'
import {randomBytes} from 'node:crypto'
import {isAddressEqual,isHash,keccak256} from 'viem'
import {linkedSources,gatewayHoldings} from '../../api/pocket/gateway-unified.ts'
import {directTyped,directHash,estimateDirect} from '../../api/pocket/base-earn-direct.ts'
import {stockCashSpec} from '../../api/pocket/base-stock-funding.ts'
import {checkGatewaySignature} from '../../api/pocket/gateway-arc-signature.mjs'

// Internal simulation only. All dependencies, including the eligibility decision,
// wrapper code hash and saved quote, belong to the server. No transfer endpoint.
export function stockCashReview(deps){
 const {wrapper,codeHash,rpc,eligible,readLink,request,quote,policy,clock}=deps
 const signed=deps.signedEligibility
 const denied=state=>({state,executable:false})
 const canBuy=owner=>eligible(owner,'NVDAc','buy')
 async function verifyWrapper(){
  if(!wrapper||!isHash(codeHash)||await rpc.getChainId()!==8453)return false
  const code=await rpc.getCode({address:wrapper})
  return !!code&&code!=='0x'&&keccak256(code)===codeHash
 }
 async function sources(owner){
  const {sources,base}=await linkedSources(owner,readLink)
  if(!base)throw Error('Missing Base wallet')
  const holdings=await gatewayHoldings(sources,request,AbortSignal.timeout(6000))
  return {...holdings,wallet:base.depositor}
 }
 // Opaque server-side handles keep pending reviews out of user input.
 const pending=new WeakMap()
 async function resume(owner,handle){
  const saved=pending.get(handle)
  if(!saved||saved.owner!==owner)return denied('unavailable')
  pending.delete(handle)
  return prepare(owner,saved.order.inputUnits,saved)
 }
 async function prepare(owner,gross,saved){
  let stage='eligibility'
  try{
   if(!owner||await canBuy(owner)!==true)return denied('ineligible')
   stage='wrapper'
   if(!/^[1-9]\d{0,14}$/.test(gross)||typeof gross!=='string'||!await verifyWrapper())return denied('unavailable')
   if(saved&&clock()>=saved.order.deadline)return denied('expired')
   stage='balances'
   const cash=await sources(owner)
   if(saved&&(!isAddressEqual(cash.wallet,saved.order.wallet)||
      !cash.rows.some(r=>r.domain===(saved.order.chain==='base'?6:26)&&isAddressEqual(r.depositor,saved.order.source))))return denied('wallet-changed')
   if(cash.pending)return denied('pending')
   const amount=BigInt(gross),fee=amount*30n/10000n
   // estimateDirect requires a positive forwarding fee in addition to gross.
   if(cash.total<=amount)return denied('insufficient')
   const possible=cash.rows.filter(r=>[26,6].includes(r.domain)&&r.cash>amount)
   if(saved&&!possible.some(r=>r.domain===(saved.order.chain==='base'?6:26)))return denied('expired')
   if(!possible.length)return denied('separate-authorization-required')
   let smallestDebit
   const now=clock(),deadline=now+120
   stage='price'
   const shares=await quote(amount-fee)
   if(typeof shares!=='bigint'||shares<=0n)return denied('unavailable')
   for(const row of possible.sort((a,b)=>b.domain-a.domain)){
    if(saved&&row.domain!==(saved.order.chain==='base'?6:26))continue
    const order=saved?.order??{symbol:'NVDAc',wallet:cash.wallet,source:row.depositor,chain:row.domain===26?'arc':'base',
     inputUnits:gross,minimumOutputUnits:String((shares*99n+99n)/100n),expectedOutputUnits:String(shares),
     deadline,salt:'0x'+randomBytes(32).toString('hex')}
    stage='spec'
    let spec=stockCashSpec(order,wrapper,now)
    const id=directHash(spec)
    if(saved&&(saved.id!==id||shares<BigInt(order.minimumOutputUnits)))return denied('expired')
    stage='policy'
    const decision=await policy(id,cash.wallet,order.symbol)
    if(decision==='pending'){
     const handle={}
     pending.set(handle,{owner,order,id})
     return {...denied('policy-pending'),handle,review:{id,wallet:cash.wallet,deadline:order.deadline}}
    }
    if(decision!==true)return denied('policy-unavailable')
    let proof
    if(signed!==undefined){
     if(clock()>=order.deadline||await canBuy(owner)!==true)return denied('unavailable')
     stage='reviewer'
     proof=await signed.issue(owner,structuredClone(order),eligibilityData(id,signed.policy))
     spec=await attachEligibility(spec,proof,signed)
     if(clock()>=order.deadline)return denied('expired')
    }
    stage='estimate'
    const {limit,cost,height}=await estimateDirect(spec,async (...args)=>{
     const response=await request(...args)
     if(!response.ok){
      const reason=(await response.clone().json().catch(()=>null))?.forwardingFailure
      if(reason?.unestimableReason==='SIMULATION_REVERTED'){
       stage=reason.revertData==='0xaf610693'?'wrapper-invalid-order':'simulation-reverted'
      }else stage='estimate-rejected'
     }
     return response
    })
    stage='intent'
    if(clock()>=order.deadline)return denied('expired')
    if(!smallestDebit||amount+limit<smallestDebit)smallestDebit=amount+limit
    if(row.cash<amount+limit){
     if(saved)return denied('expired')
     continue
    }
    const {digest}=directTyped(spec,String(limit),height)
    if(await canBuy(owner)!==true)return denied('ineligible')
    if(clock()>=order.deadline)return denied('expired')
    return {state:'preview',executable:false,estimatedFee:String(fee+cost),maxDebit:String(amount+limit),
      saved:{owner,order,id,proof,transferHash:directHash(spec),limit:String(limit),height,digest}}
   }
   return denied(cash.total>=smallestDebit?'separate-authorization-required':'insufficient')
  }catch{
   deps.report?.(stage)
   return denied('unavailable')
  }
 }
 async function validate(saved,session){
  try{
   const {owner,order,id,proof,transferHash,limit,height,digest}=structuredClone(saved)
   if(!owner||!session.userToken||owner!==session.owner||await canBuy(owner)!==true)return denied('ineligible')
   if(clock()>=order.deadline)return denied('expired')
   if(order.symbol!=='NVDAc'||!await verifyWrapper())return denied('unavailable')
   const original=stockCashSpec(order,wrapper,clock())
   const spec=signed===undefined?original:await attachEligibility(original,proof,signed)
   if(directHash(original)!==id||directHash(spec)!==transferHash||directTyped(spec,limit,height).digest!==digest||
      await policy(id,order.wallet,order.symbol)!==true)return denied('unavailable')
   const {link,wallet,client}=await deps.identity(owner,order.chain,session.userToken)
   if(!isAddressEqual(link.circleWalletAddress,order.source)||
      !await checkGatewaySignature({owner,link,wallet,digest,signature:session.signature},client,order.chain))
      return denied('invalid-approval')
   const [cash,price,out]=await Promise.all([sources(owner),estimateDirect(spec,request),
    quote(BigInt(order.inputUnits)-BigInt(order.inputUnits)*30n/10000n)])
   const row=cash.rows.find(r=>r.domain===spec.sourceDomain)
   if(!row||!isAddressEqual(row.depositor,order.source)||!isAddressEqual(cash.wallet,order.wallet))return denied('wallet-changed')
   if(cash.pending)return denied('pending')
   if(row.cash<BigInt(spec.value)+BigInt(limit))return denied('insufficient')
   const block=await client.getBlockNumber({cacheTime:0})
   if(typeof block!=='bigint'||typeof out!=='bigint'||out<BigInt(order.minimumOutputUnits)||price.limit>BigInt(limit)||
      block>=BigInt(height)||clock()>=order.deadline)return denied('expired')
   if(await canBuy(owner)!==true||await policy(id,order.wallet,order.symbol)!==true||clock()>=order.deadline)return denied('unavailable')
   return {state:'validated',executable:false}
  }catch{return denied('unavailable')}
 }
 return {prepare:(owner,gross)=>prepare(owner,gross),resume,validate}
}
