import {encodeFunctionData,isAddress,padHex,parseAbi,zeroAddress,type Address} from 'viem'
import {encryptCircleEntitySecret} from '../circle-developer-treasury.js'
import {fastQuote,fastHook,executor,token,messenger,type FastPlan} from './gateway-fast-base.js'
import {fastProof} from './gateway-fast-proof.js'

export const settlement='0x355d59e587a0e93751078806068f97969f2628bb' as const
export type Route={arc:Address;arcId:string}
export type Batch={key:string;reference:string;credit:string;plan:FastPlan}
function check(value:unknown):asserts value{if(!value)throw Error('Naira settlement unavailable')}
const abi=parseAbi(['function executeBatch((address target,uint256 value,bytes data)[] calls)',
 'function approve(address,uint256)',
 'function depositForBurnWithHookAndFees(uint256,uint32,bytes32,address,bytes32,bytes,(bytes,address))'])
export function sponsoredBatch(b:Batch){
 const p=b.plan,amount=BigInt(b.credit),fee=BigInt(p.providerFee)
 check(isAddress(p.arc)&&p.arc!==zeroAddress&&p.arc.toLowerCase()!==settlement&&amount>=1000000n&&fee>=0n)
 const approve=(n:bigint)=>({target:token as Address,value:0n,data:encodeFunctionData({abi,functionName:'approve',args:[messenger,n]})})
 const dest=padHex(executor)
 return encodeFunctionData({abi,functionName:'executeBatch',args:[[approve(0n),approve(amount+fee),
  {target:messenger,value:0n,data:encodeFunctionData({abi,functionName:'depositForBurnWithHookAndFees',
    args:[amount,26,dest,token,dest,fastHook(settlement,p.arc),[p.signedQuote,settlement]]})},
  approve(0n)]]})
}
async function circle(path:string,body?:object){
 const key=process.env.CIRCLE_API_KEY
 check(key)
 const r=await fetch('https://api.circle.com/v1/w3s/'+path,{method:body?'POST':'GET',redirect:'error',cache:'no-store',
  signal:AbortSignal.timeout(12000),headers:{Authorization:'Bearer '+key,'Content-Type':'application/json'},body:body?JSON.stringify(body):undefined})
 check(r.ok)
 return (await r.json()).data
}
export async function verifyFundingWallet(){
 const id=process.env.POCKET_NAIRA_WALLET_ID
 check(id&&/^[a-f0-9-]{36}$/i.test(id)&&id!==process.env.POCKET_BILLS_TREASURY_WALLET_ID&&id!==process.env.MARKETPLACE_HOLDING_WALLET_ID)
 const {wallet:w}=await circle('wallets/'+id)
 check(w.id===id&&w.address.toLowerCase()===settlement&&w.blockchain==='BASE'&&w.state==='LIVE'&&w.accountType==='SCA'&&
  w.custodyType==='DEVELOPER'&&w.refId==='pocket-naira-funding')
 return id
}
export async function quoteNaira(route:Route,credit:string){
 const plan=await fastQuote(settlement,route.arc,route.arcId,credit)
 const max=process.env.POCKET_NAIRA_SPONSOR_MAX_MICRO_USDC
 check(max&&/^\d+$/.test(max)&&BigInt(plan.providerFee)<=BigInt(max))
 return plan
}
export async function submitNaira(b:Batch){
 const walletId=await verifyFundingWallet()
 const secret=process.env.CIRCLE_ENTITY_SECRET
 check(secret&&/^[a-f0-9]{64}$/i.test(secret))
 const {publicKey}=await circle('config/entity/publicKey')
 const entitySecretCiphertext=encryptCircleEntitySecret(secret,publicKey)
 check(b.plan.expiry>Date.now()+15000)
 const {id}=await circle('developer/transactions/contractExecution',{walletId,contractAddress:settlement,
  callData:sponsoredBatch(b),entitySecretCiphertext,idempotencyKey:b.key,refId:b.reference,feeLevel:'HIGH'})
 check(typeof id==='string'&&/^[a-f0-9-]{36}$/i.test(id))
 return id
}
export async function resolveNairaTx(reference:string,id?:string){
 const walletId=process.env.POCKET_NAIRA_WALLET_ID
 check(walletId&&/^[a-f0-9-]{36}$/i.test(walletId))
 const rows=id?[(await circle('transactions/'+encodeURIComponent(id))).transaction]:
  (await circle('transactions?'+new URLSearchParams({walletIds:walletId,refId:reference,custodyType:'DEVELOPER',pageSize:'2'}))).transactions
 if(rows.length!==1)return null
 const tx=rows[0]
 check(tx.walletId===walletId&&tx.blockchain==='BASE'&&tx.refId===reference&&(!id||tx.id===id))
 return /^0x[a-f0-9]{64}$/i.test(tx.txHash||'')?tx.txHash.toLowerCase() as `0x${string}`:null
}
export function verifyNairaCredit(b:Batch,hash:`0x${string}`){
 return fastProof({hash,wallet:settlement,credit:b.credit,fee:b.plan.providerFee,recipient:zeroAddress,fast_plan:b.plan,sponsored:true})
}
