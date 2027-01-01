import {encodeAbiParameters,encodeFunctionData,parseAbi,padHex,concatHex,toHex,isAddress,zeroAddress,type Address,type Hex} from 'viem'
import {coversDepositGas} from './gateway-gas-quote.js'
import {nativeFeeToUsdcUnits,readEthUsdcRate} from '../payment-network-fees.js'
import {evmGasRecipient} from '../../src/lib/platformFees.js'

export const fastEnabled=()=>process.env.POCKET_GATEWAY_FAST_BASE==='true'&&
 process.env.POCKET_GATEWAY_ARC_DEPOSIT==='true'
export const token='0x833589fcd6edb6e08f4c7c32d4f71b54bda02913'
export const arcToken='0x3600000000000000000000000000000000000000'
export const gateway='0x77777777dcc4d5a8b6e418fd04d8997ef11000ee'
export const executor='0xfa7be2f04f3ad4ca969260729c6d45b5625984a7'
const handler='0x16529813203f77e036576666336554a1210dce4d'
export const messenger='0x71f54f818671cd0d7ea140da213e5c8b5c92a408'
const burn='depositForBurnWithHookAndFees(uint256,uint32,bytes32,address,bytes32,bytes,(bytes,address))'
const abi=parseAbi(['function executeBatch((address target,uint256 value,bytes data)[] calls)',
 'function approve(address,uint256)','function transfer(address,uint256)',
 'function depositFor(address,address,uint256)',
 'function depositForBurnWithHookAndFees(uint256,uint32,bytes32,address,bytes32,bytes,(bytes,address))'])
function check(ok:unknown):asserts ok{if(!ok)throw Error('Fast deposit unavailable')}
function frame(name:string,payload:Hex):Hex{
 return concatHex([toHex(name,{size:24}),toHex(1,{size:4}),toHex((payload.length-2)/2,{size:4}),payload])
}
// Circle Unified Balance Kit 1.10.7 FORWARD + generic executor + depositFor.
// The amount patch is at byte 68 of depositFor(address,address,uint256).
export function fastHook(wallet:Address,arc:Address){
 check(isAddress(wallet)&&isAddress(arc)&&wallet!==zeroAddress&&arc!==zeroAddress)
 const call=encodeFunctionData({abi,functionName:'depositFor',args:[arcToken,arc,0n]})
 const payload=encodeAbiParameters([{type:'address'},{type:'address'},{type:'bytes'},{type:'uint256[]'}],
  [gateway,gateway,call,[68n]])
 const action=encodeAbiParameters([{type:'uint8'},{type:'bytes32'},{type:'address'},{type:'bytes'}],
  [1,padHex(wallet),handler,payload])
 return concatHex([frame('cctp-forward','0x'),frame('circle-generic-executor',action)])
}
export type FastPlan={arc:Address;arcId:string;signedQuote:Hex;providerFee:string;expiry:number}
async function iris(path:string,body:unknown){
 const res=await fetch('https://iris-api.circle.com/v2/quote/'+path,{method:'POST',redirect:'error',
  signal:AbortSignal.timeout(6000),headers:{'Content-Type':'application/json'},body:JSON.stringify(body)})
 check(res.ok)
 return res.json()
}
async function candidate(wallet:Address,arc:Address,arcId:string,amount:string,post:typeof iris){
 const hookData=fastHook(wallet,arc)
 const q=await post('burn/usdc/6/26',{amount,feeToken:token,requests:[
  {type:'FORWARD',params:{hookData,destinationCaller:executor}},{type:'PRE_FINALITY'}]})
 check(String(q.burnAmount)===amount&&q.feeToken?.toLowerCase()===token&&/^0x([a-f0-9]{2}){1,4096}$/i.test(q.signedQuote)&&
  /^[0-9]{1,16}$/.test(q.feeTotalAmount)&&q.expiry?.mode==='TIMESTAMP')
 const expiry=Number(q.expiry.expiresAt)*1000
 check(Number.isSafeInteger(expiry)&&expiry>Date.now()+45000&&expiry<Date.now()+180000)
 const validation=post('validate/usdc/6',{abiSignature:burn,args:[amount,'26',padHex(executor),token,padHex(executor),hookData,[q.signedQuote,wallet]]})
 // Start verification immediately. A concurrent wallet failure must not leave a rejected promise.
 const validated=validation.then(verified=>verified.claimable===true&&verified.feeToken?.toLowerCase()===token&&String(verified.feeTotalAmount)===String(q.feeTotalAmount)&&
  verified.signedQuote===q.signedQuote&&Number(verified.expiry?.expiresAt)===Number(q.expiry.expiresAt)).catch(()=>false)
 const plan:FastPlan={arc,arcId,providerFee:String(q.feeTotalAmount),expiry,signedQuote:q.signedQuote}
 return {plan,validated}
}
export async function fastQuote(wallet:Address,arc:Address,arcId:string,amount:string,post=iris):Promise<FastPlan>{
 const {plan,validated}=await candidate(wallet,arc,arcId,amount,post)
 check(await validated)
 return plan
}
export function fastBatch(plan:FastPlan,wallet:Address,amount:bigint,totalFee:bigint){
 const fee=BigInt(plan.providerFee),gas=totalFee-fee
 check(amount>0n&&gas>0n&&fee>=0n)
 const approve=(n:bigint)=>({target:token as Address,value:0n,data:encodeFunctionData({abi,functionName:'approve',args:[messenger,n]})})
 const recipient=evmGasRecipient({feeRoutingVersion:2})
 return encodeFunctionData({abi,functionName:'executeBatch',args:[[
  approve(0n),approve(amount+fee),
  {target:messenger,value:0n,data:encodeFunctionData({abi,functionName:'depositForBurnWithHookAndFees',
   args:[amount,26,padHex(executor),token,padHex(executor),fastHook(wallet,plan.arc),[plan.signedQuote,wallet]]})},
  approve(0n),{target:token,value:0n,data:encodeFunctionData({abi,functionName:'transfer',args:[recipient,gas]})}
 ]]})
}
const defaults={
 quote:candidate,post:iris,rate:readEthUsdcRate,
 balance:async(address:string)=>(await import('../circle-solana-email.js')).gatewayBaseUsdcBalance(address,'base'),
 estimator:async(p:Wallet)=>(await import('../circle-solana-email.js')).ownedBatchEstimator(p)
}
type Wallet={walletAddress:string;walletId:string;userToken:string;chain:'base'|'arc'}
// Never log provider errors, wallet identifiers, amounts or credentials.
async function reviewStep<T>(stage:'quote'|'rate'|'balance'|'wallet'|'simulation',read:()=>Promise<T>):Promise<T>{
 const start=Date.now()
 try{return await read()}catch(error){
  console.warn('[gateway] base-review '+stage)
  throw error
 }finally{
  const elapsed=Date.now()-start
  if(elapsed>=1000)console.info('[gateway] slow review step',stage,elapsed)
 }
}
// Max requests a second quote for the net amount. Seed its first simulation
// with the previous gas estimate only. Never reuse a quote or an approval.
// A starting guess only. Reprice the native estimate using today's live
// quote rate, then require an exact simulation for this wallet and batch.
const gasSeeds=new Map<string,{native:string;until:number}>()
export async function fastReview(input:Wallet,arc:Address,arcId:string,credit:string,deps:Partial<typeof defaults>={}){
 check(input.chain==='base'&&isAddress(input.walletAddress)&&!!arcId&&/^[1-9][0-9]{0,15}$/.test(credit))
 const d={...defaults,...deps},wallet=input.walletAddress,amount=BigInt(credit)
 const started=Date.now()
 const [{plan,validated},rate,available,estimate]=await Promise.all([
  reviewStep('quote',()=>d.quote(wallet,arc,arcId,credit,d.post)),reviewStep('rate',()=>d.rate()),
  reviewStep('balance',()=>d.balance(wallet)),reviewStep('wallet',()=>d.estimator(input))])
 const provider=BigInt(plan.providerFee)
 const key=input.walletId+':'+wallet.toLowerCase()
 const seed=gasSeeds.get(key)
 const guess=seed&&seed.until>Date.now()?nativeFeeToUsdcUnits(seed.native,rate):1n
 let gas=amount+provider+guess<=available?guess:1n
 const simulationStart=Date.now()
 for(let i=0;i<5;i++){
  // One extra pass on the same live plan instead of replaying the entire review.
  if(i===4&&(Date.now()-started>=10000||plan.expiry<=Date.now()+45000))break
  const fee=provider+gas,debit=amount+fee
  if(debit>BigInt(Number.MAX_SAFE_INTEGER)||debit>available){
   check(await validated)
   return debit>BigInt(Number.MAX_SAFE_INTEGER)?{code:'cap'} as const:{code:'insufficient'} as const
  }
  // Only a read-only simulation can overlap validation. No second pass, cache
  // write or review until Circle has validated this exact quote.
  const [native]=await Promise.all([
   reviewStep('simulation',()=>estimate(fastBatch(plan,wallet,amount,fee))),
   reviewStep('quote',async()=>check(await validated))
  ])
  const next=nativeFeeToUsdcUnits(native,rate)
  // A cached starting point must match exactly. Later passes use this quote's own estimates.
  if(i===0?gas===next&&next>0n:coversDepositGas(gas,next)){
   if(!(plan.expiry>Date.now()+45000))console.warn('[gateway] base-review expiry')
   check(plan.expiry>Date.now()+45000)
   if(gasSeeds.size>=128)gasSeeds.clear()
   gasSeeds.set(key,{native,until:Date.now()+900000})
   if(Date.now()-started>1000)console.info('[gateway] fast review','setupMs',simulationStart-started,'simulations',i+1,'simulationMs',Date.now()-simulationStart)
   return {plan,credit,fee:String(fee),debit:String(debit),validMs:30000} as const
  }
  gas=next
 }
 console.warn('[gateway] base-review unstable-fee')
 throw Object.assign(Error('Fast deposit estimate changed'),{code:'DEPOSIT_FEE_UNSTABLE'})
}
