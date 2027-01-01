import {fastProof} from './gateway-fast-proof.js'
import {fastEnabled,fastQuote,type FastPlan} from './gateway-fast-base.js'
import {mainnet,solanaDelivery} from './gateway-solana-delivery.mjs'
import {gatewaySigning,verifyGatewaySolana} from './gateway-multi.mjs'
import {transferHash} from './gateway-delivery.mjs'
import {solanaEarnSpec} from './gateway-unified.js'
import {solanaEstimate,type SolPlan} from './base-earn-direct.js'
import type {Request,Response} from 'express'
import {randomBytes,randomUUID} from 'node:crypto'
import {formatUnits,createPublicClient,http,isAddress,zeroAddress,type Address,type Hex} from 'viem'
import {verifiedPrivyUser} from '../local-currency-profile.js'
import {circleLinkKey,readCircleLink} from '../privy-circle-link.js'
import {queryDurablePostgres as sql} from '../render-durable-store.js'
import {evmGasRecipient} from '../../src/lib/platformFees.js'
import {consumePocketPaymentApproval} from './payment-security.js'
import {canFundBaseEarn} from './gateway-review.js'
import {cashSend} from './gateway-send.js'
import {verifyBaseDeposit} from './gateway-deposit-proof.js'
import {performance} from './base-earn-performance.js'
import {EarnAmountTooSmall,settledShares,abi,check,earnBatch,simulateFastEarn,simulateEarn,usdc,vaults,verifyEarn,type Vault} from './base-earn-plan.js'

import {directQuote,directHash,directShares,directTyped,earnDepositSpec,estimateDirect,executor,type DirectSource,type DirectPlan} from './base-earn-direct.js'
import {multiJournal} from './gateway-multi-journal.mjs'
import {checkGatewaySignature} from './gateway-arc-signature.mjs'
import {unifiedAccount,linkedSources} from './gateway-unified.js'
const earnJournal=multiJournal(sql)
const arcRpc=createPublicClient({transport:http(process.env.PRIVATE_RPC_URL_ARC_MAINNET||'https://rpc.mainnet.arc.io',{retryCount:0,timeout:6000})})
const rpc=createPublicClient({transport:http(process.env.PRIVATE_RPC_URL?.trim()||'https://mainnet.base.org',{batch:true,retryCount:0,timeout:6000})})
const keys=Object.keys(vaults) as Vault[]
import {eligible,listings} from './base-earn-rates.js'
import {readEthUsdcRate} from '../payment-network-fees.js'
type Entry={fast_plan?:string;sol_plan?:string;direct?:string;id:string;owner:string;wallet:Address;vault:Vault;gross:string;withdraw:boolean;payment:string;state:string;fee:string;challenge:string;nonce:string;hash:string;settled_ms:string;expires:string;source:string}
let init:Promise<unknown>|undefined
const services={fastProof,fastEnabled,fastQuote,solanaDelivery,request:fetch,earnJournal,arcRpc,sql,readCircleLink,canFundBaseEarn,cashSend,consumePocketPaymentApproval,rpc,listings,readEthUsdcRate,verifyBaseDeposit,circle:()=>import('../circle-solana-email.js')}
export async function run(owner:string,b:Record<string,string>,deps=services){
 const {sql,readCircleLink,canFundBaseEarn,cashSend,consumePocketPaymentApproval,rpc,listings,readEthUsdcRate,verifyBaseDeposit}=deps
 const link=await readCircleLink(circleLinkKey(owner,'base','payment'))
 check(link&&link.privyUserId===owner&&link.chain==='base'&&link.purpose==='payment'&&link.circleBlockchain==='BASE'&&link.circleWalletId&&isAddress(link.circleWalletAddress)&&link.circleWalletAddress!==zeroAddress)
 const wallet=link.circleWalletAddress.toLowerCase() as Address
 async function holding(address:Address,blockNumber:bigint){
   const shares=await rpc.readContract({abi,address,blockNumber,functionName:'balanceOf',args:[wallet]})
   const units=shares?await rpc.readContract({abi,address,blockNumber,functionName:'previewRedeem',args:[shares]}):0n
   return {shares,units}
 }
 if(b.action==='overview'&&b.view==='balance'){
  // Home needs only redeemable USDC at one verified Base block.
  const [chain,blockNumber]=await Promise.all([rpc.getChainId(),rpc.getBlockNumber()])
  check(chain===8453)
  const items=await Promise.all(keys.map(async vault=>{
   const address=vaults[vault]
   const {units}=await holding(address,blockNumber)
   return {vault,units:String(units)}
  }))
  return {items,wallet}
 }
 const input={chain:'base' as const,walletId:link.circleWalletId,walletAddress:wallet,userToken:b.userToken}
 init??=sql(`CREATE TABLE IF NOT EXISTS pocket_base_earn_v1(
 id uuid primary key,owner text not null,active text unique,wallet text not null,vault text not null,gross text not null,
 withdraw boolean not null,source text,payment text unique,state text not null,fee text,nonce uuid unique,expires bigint,challenge text unique,hash text unique,
 created_at timestamptz default now())`).then(()=>sql('ALTER TABLE pocket_base_earn_v1 ADD COLUMN IF NOT EXISTS fast_plan text')).then(()=>sql('ALTER TABLE pocket_base_earn_v1 ADD COLUMN IF NOT EXISTS sol_plan text')).then(()=>sql('ALTER TABLE pocket_base_earn_v1 ADD COLUMN IF NOT EXISTS direct text')).then(()=>sql('ALTER TABLE pocket_base_earn_v1 ADD COLUMN IF NOT EXISTS settled_ms bigint')).then(()=>sql('ALTER TABLE pocket_base_earn_v1 ADD COLUMN IF NOT EXISTS share_units text')).then(()=>sql("UPDATE pocket_base_earn_v1 SET active=NULL WHERE withdraw=true AND active IS NOT NULL AND state IN ('ready','review')")).catch(e=>{init=undefined;throw e})
 await init
 const current=(await sql<Entry>('SELECT * FROM pocket_base_earn_v1 WHERE active=$1',[owner])).rows[0]
 if(current)check(current.wallet===wallet)
 if(b.action==='overview'){
  check(await rpc.getChainId()===8453)
  const [list,history,blockNumber]=await Promise.all([
   listings().catch(()=>[]),
   sql<{vault:Vault;withdraw:boolean;gross:string;fee:string;share_units:string|null}>(
    "SELECT vault,withdraw,gross,CASE WHEN direct IS NULL THEN fee ELSE '0' END AS fee,share_units FROM pocket_base_earn_v1 WHERE owner=$1 AND wallet=$2 AND state='completed' ORDER BY settled_ms,created_at",[owner,wallet]),
   rpc.getBlockNumber()
  ])
  const items=await Promise.all(keys.map(async vault=>{
   const address=vaults[vault],v=list.find(x=>eligible(x,vault))
   const {shares,units}=await holding(address,blockNumber)
   return {vault,apy:v?.currentApy??null,units:String(units),...performance(history.rows.filter(x=>x.vault===vault),shares,units)}
  }))
  return {items,wallet,active:current?{id:current.id,state:current.state,vault:current.vault,gross:current.gross,withdraw:current.withdraw}:null}
 }
 if(b.action==='start'){
  check(!current&&keys.includes(b.vault as Vault)&&/^[1-9]\d{0,14}$/.test(b.gross)&&['deposit','withdraw'].includes(b.direction))
  const vault=b.vault as Vault,withdraw=b.direction==='withdraw',id=randomUUID()
  if(BigInt(b.gross)<=1n)return {state:'too-small'}
  check(await canFundBaseEarn(owner)&&await rpc.getChainId()===8453)
  const address=vaults[vault]
  check((await rpc.readContract({abi,address,functionName:'asset'})).toLowerCase()===usdc)
  if(withdraw){
   const [shares,required]=await Promise.all([rpc.readContract({abi,address,functionName:'balanceOf',args:[wallet]}),rpc.readContract({abi,address,functionName:'previewWithdraw',args:[BigInt(b.gross)]})])
   if(!required||required>shares)return {state:'insufficient'}
   await sql("INSERT INTO pocket_base_earn_v1(id,owner,active,wallet,vault,gross,withdraw,state) VALUES($1,$2,NULL,$3,$4,$5,true,'ready')",[id,owner,wallet,vault,b.gross])
   return {id,state:'ready'}
  }
  check((await listings()).some(v=>eligible(v,vault)))
  check(await rpc.readContract({abi,address,functionName:'previewDeposit',args:[BigInt(b.gross)]})>0n)
  if(b.direct==='1'){
   const sources:DirectSource[]=[{chain:'base',address:wallet,walletId:link.circleWalletId}]
   if(process.env.POCKET_GATEWAY_ARC_DEPOSIT==='true'){
    const arc=await readCircleLink(circleLinkKey(owner,'arc','payment'))
    if(arc&&arc.privyUserId===owner&&arc.chain==='arc'&&arc.purpose==='payment'&&arc.circleBlockchain==='ARC'&&arc.circleWalletId&&isAddress(arc.circleWalletAddress))sources.push({chain:'arc',address:arc.circleWalletAddress.toLowerCase() as Address,walletId:arc.circleWalletId})
   }
   const linked=await linkedSources(owner,readCircleLink)
   const solana=linked.sources.find(s=>s.domain===5)?.depositor
   const result=await directQuote(vault,wallet,b.gross,sources,deps.request,solana)
   if(result.state==='solana-cash'&&solana){
    if(!deps.solanaDelivery)return {state:'solana-unavailable'}
    const solLink=await readCircleLink(circleLinkKey(owner,'solana','payment'))
    check(solLink&&solLink.circleWalletAddress===solana&&solLink.privyUserId===owner&&solLink.chain==='solana'&&solLink.purpose==='payment'&&solLink.circleBlockchain==='SOL')
    const salt='0x'+randomBytes(32).toString('hex')
    const spec=solanaEarnSpec(solana,wallet,b.gross,salt)
    const {cost,limit,height}=await solanaEstimate(spec,deps.request)
    if(result.available<BigInt(b.gross)+limit)return {state:result.fragmented?'split':'insufficient'}
    const available=result.available-BigInt(b.gross)
    const ceiling=(limit*120n+99n)/100n
    const maxFee=String(ceiling>available?available:ceiling)
    const plan:SolPlan={address:solana,walletId:solLink.circleWalletId,maxFee,height,salt}
    const expiresAt=Date.now()+120000,payment='earn-sol:'+id
    await sql("INSERT INTO pocket_base_earn_v1(id,owner,wallet,vault,gross,withdraw,source,payment,state,expires,sol_plan) VALUES($1,$2,$3,$4,$5,false,'solana',$6,'sol-review',$7,$8)",[id,owner,wallet,vault,b.gross,payment,expiresAt,JSON.stringify(plan)])
    return {state:'sol-review',id,source:solana,quote:{sourceChain:'solana',destinationChain:'base',recipient:wallet,credit:b.gross,estimatedFee:String(cost),maxDebit:String(BigInt(b.gross)+BigInt(maxFee)),expiresAt,payment}}
   }
   if(result.state!=='direct')return result
   const {plan,spec}=result
   const expiresAt=Date.now()+60000,payment='earn-direct:'+id
   const signed=directTyped(spec,plan.maxFee,plan.height)
   await sql("INSERT INTO pocket_base_earn_v1(id,owner,wallet,vault,gross,withdraw,source,payment,state,expires,direct,fee) VALUES($1,$2,$3,$4,$5,false,$6,$7,'direct',$8,$9,$10)",[id,owner,wallet,vault,b.gross,plan.chain,payment,expiresAt,JSON.stringify(plan),plan.maxFee])
   return {id,state:'direct',source:plan.address,quote:{...signed,payment,token:id,credit:b.gross,estimatedFee:plan.estimatedFee,maxDebit:String(BigInt(b.gross)+BigInt(plan.maxFee)),expiresAt,sourceChain:plan.chain,destinationChain:'base',recipient:wallet}}
  }
  for(const source of ['base','arc']){
   if(source==='arc'&&process.env.POCKET_GATEWAY_ARC_DEPOSIT!=='true')continue
   const quote=await cashSend(owner,{action:'send-review',sourceChain:source,destinationChain:'base',recipient:wallet,pocketId:'',credit:b.gross})
   if('state' in quote&&quote.state==='insufficient')continue
   if(!('digest' in quote))return {state:'pending'}
   const account=await readCircleLink(circleLinkKey(owner,source,'payment'))
   check(account&&account.privyUserId===owner&&account.chain===source&&isAddress(account.circleWalletAddress))
   await sql("INSERT INTO pocket_base_earn_v1(id,owner,wallet,vault,gross,withdraw,source,payment,state,expires) VALUES($1,$2,$3,$4,$5,false,$6,$7,'quote',$8)",[id,owner,wallet,vault,b.gross,source,quote.payment,quote.expiresAt])
   return {id,state:'quote',quote,source:account.circleWalletAddress}
  }
  return {state:'insufficient'}
 }
 const row=(await sql<Entry>('SELECT * FROM pocket_base_earn_v1 WHERE owner=$1 AND id=$2 AND wallet=$3',[owner,b.id,wallet])).rows[0]
 check(row)
 const {id,vault,withdraw,gross,state}=row
 const fast:FastPlan|undefined=row.fast_plan?JSON.parse(row.fast_plan):undefined
 const p={vault,wallet,withdraw,gross:BigInt(gross),fast}
 const destination=async()=>{
  const a=await readCircleLink(circleLinkKey(owner,'arc','payment'))
  check(a&&a.privyUserId===owner&&a.chain==='arc'&&a.purpose==='payment'&&a.circleBlockchain==='ARC'&&a.circleWalletId&&isAddress(a.circleWalletAddress)&&a.circleWalletAddress!==zeroAddress)
  return {arc:a.circleWalletAddress.toLowerCase() as Address,arcId:a.circleWalletId}
 }
 if(row.sol_plan&&state==='sol-review'){
  const plan:SolPlan=JSON.parse(row.sol_plan)
  const expiresAt=Number(row.expires),payment=row.payment,connection=deps.solanaDelivery
  check(!withdraw&&!current&&connection&&payment==='earn-sol:'+id&&row.source==='solana'&&b.userToken&&(b.action==='sol-approval'||b.action==='fund'))
  if(expiresAt<=Date.now())return {state:'expired'}
  const source=await readCircleLink(circleLinkKey(owner,'solana','payment'))
  check(source&&source.privyUserId===owner&&source.chain==='solana'&&source.purpose==='payment'&&source.circleBlockchain==='SOL'&&source.circleWalletAddress===plan.address&&source.circleWalletId===plan.walletId)
  const spec=solanaEarnSpec(plan.address,wallet,gross,plan.salt)
  const intent={spec,maxFee:plan.maxFee,maxBlockHeight:plan.height}
  const {message}=gatewaySigning(intent)
  check(message)
  if(b.action==='fund')verifyGatewaySolana(intent,b.signature)
  const circle=await deps.circle()
  const [owned,bal,estimate,offers,allowed]=await Promise.all([
   circle.readCircleUserWallet(b.userToken,'solana',plan.walletId),
   unifiedAccount([{domain:5,depositor:plan.address}],deps.request),
   solanaEstimate(spec,deps.request),listings(),canFundBaseEarn(owner),mainnet(connection)])
  check(owned&&owned.id===plan.walletId&&owned.blockchain==='SOL'&&owned.address===plan.address&&owned.state==='LIVE'&&owned.custodyType==='ENDUSER')
  check(allowed&&offers.some(v=>eligible(v,vault))&&bal.state==='ready'&&bal.units&&BigInt(bal.units)>=p.gross+BigInt(plan.maxFee))
  const height=await connection.getBlockHeight('confirmed')
  check(Number.isSafeInteger(height)&&height>0)
  if(Date.now()>=expiresAt||BigInt(height)>=BigInt(plan.height)||estimate.limit>BigInt(plan.maxFee))return {state:'expired'}
  if(b.action==='sol-approval'){
   const challenge=await circle.createEarnSolanaSignature({walletId:plan.walletId,userToken:b.userToken,message,
    memo:'Fund Earn from Pocket Cash. '+formatUnits(p.gross,6)+' USDC to your Base wallet. Maximum debit '+formatUnits(p.gross+BigInt(plan.maxFee),6)+' USDC including fees.'})
   check(challenge.challengeId)
   return {state:'sol-approval',challengeId:challenge.challengeId}
  }
  const cursor=await rpc.getBlockNumber({cacheTime:0})
  check(cursor>0n&&await rpc.getChainId()===8453)
  const result=await deps.earnJournal.start({owner,payment,sources:[{domain:6,depositor:wallet},{domain:5,depositor:plan.address}],review:async()=>{
   check(Date.now()<expiresAt&&await consumePocketPaymentApproval(b.approval,owner))
   check((await sql("UPDATE pocket_base_earn_v1 SET state='sol-funding',active=owner WHERE id=$1 AND state='sol-review'",[id])).rowCount===1)
   return {total:gross,expiresAt,proofs:[{domain:5,source:spec.sourceDepositor,units:gross,hash:transferHash(spec),cursor:String(cursor),minter:'0x'+spec.destinationContract.slice(-40),token:usdc,recipient:wallet}]}
  },submit:async()=>{
   const response=await deps.request('https://gateway-api.circle.com/v1/transfer?enableForwarder=true',{method:'POST',redirect:'error',cache:'no-store',headers:{'content-type':'application/json'},signal:AbortSignal.timeout(12000),body:JSON.stringify([{burnIntent:intent,signature:b.signature}])})
   check(response.ok)
   await response.body?.cancel()
  }})
  return {state:result.state==='busy'?'busy':'sol-funding',id}
 }
 if(state==='sol-funding'){
  check(b.action==='status'&&current?.id===id&&row.payment==='earn-sol:'+id&&row.sol_plan)
  const proof=await deps.earnJournal.lookup(owner,row.payment)
  if(!proof){
   await sql("UPDATE pocket_base_earn_v1 SET active=NULL,state='cancelled' WHERE id=$1 AND state='sol-funding'",[id])
   return {state:'cancelled',id}
  }
  if(proof.state!=='funded')return {state:'sol-funding',id}
  check(proof.transactions?.length===1)
  await sql("UPDATE pocket_base_earn_v1 SET state='ready' WHERE id=$1 AND state='sol-funding'",[id])
  return {state:'ready',id}
 }
 if(row.direct&&state!=='completed'&&state!=='cancelled'){
  const plan:DirectPlan=JSON.parse(row.direct)
  const payment=row.payment
  check(!withdraw&&payment==='earn-direct:'+id&&plan.chain===row.source&&plan.maxFee===row.fee)
  const spec=earnDepositSpec(vault,wallet,p.gross,plan.salt,plan.address,plan.chain)
  const expiresAt=Number(row.expires)
  const journal=deps.earnJournal
  if(b.action==='fund'){
   check(state==='direct'&&!current&&b.token===id&&b.userToken&&b.signature&&b.approval)
   if(Date.now()>=expiresAt)return {state:'expired'}
   const source=plan.chain==='base'?link:await readCircleLink(circleLinkKey(owner,'arc','payment'))
   check(source&&source.circleWalletId===plan.walletId&&source.circleWalletAddress.toLowerCase()===plan.address&&source.circleBlockchain===plan.chain.toUpperCase())
   const {data,digest}=directTyped(spec,plan.maxFee,plan.height)
   const client=plan.chain==='base'?rpc:deps.arcRpc
   const circle=await deps.circle()
   const [userWallet,price,balance,allowed,offers]=await Promise.all([
    circle.readCircleUserWallet(b.userToken,plan.chain,plan.walletId),estimateDirect(spec,deps.request),
    unifiedAccount([{domain:plan.chain==='base'?6:26,depositor:plan.address}],deps.request),
    canFundBaseEarn(owner),listings()])
   check(allowed&&offers.some(v=>eligible(v,vault))&&balance.state==='ready'&&balance.units&&BigInt(balance.units)>=p.gross+BigInt(plan.maxFee))
   if(price.limit>BigInt(plan.maxFee)||Date.now()>=expiresAt)return {state:'expired'}
   check(await checkGatewaySignature({owner,link:source,wallet:userWallet,digest,signature:b.signature},client,plan.chain))
   const cursor=await rpc.getBlockNumber({cacheTime:0})
   check(cursor>0n&&await rpc.getChainId()===8453&&BigInt(plan.height)>await client.getBlockNumber({cacheTime:0}))
   const sources=[{domain:6,depositor:wallet},...(plan.chain==='arc'?[{domain:26,depositor:plan.address}]:[])]
   const result=await journal.start({owner,payment,sources,review:async()=>{
    check(Date.now()<expiresAt&&await consumePocketPaymentApproval(b.approval,owner))
    check((await sql("UPDATE pocket_base_earn_v1 SET state='investing',active=owner WHERE id=$1 AND state='direct'",[id])).rowCount===1)
    return {total:gross,expiresAt,proofs:[{domain:spec.sourceDomain,source:spec.sourceDepositor,units:gross,hash:directHash(spec),cursor:String(cursor),minter:'0x'+spec.destinationContract.slice(-40),token:usdc,recipient:executor}]}
   },submit:async()=>{
    const response=await deps.request('https://gateway-api.circle.com/v1/transfer?enableForwarder=true',{method:'POST',redirect:'error',cache:'no-store',headers:{'content-type':'application/json'},signal:AbortSignal.timeout(12000),body:JSON.stringify([{burnIntent:data.message,signature:b.signature,contractSigner:true}])})
    check(response.ok)
    const result=await response.json()
    if(typeof result.transferId==='string'&&/^[a-zA-Z0-9_-]{1,128}$/.test(result.transferId))await sql("UPDATE pocket_base_earn_v1 SET challenge=$2 WHERE id=$1 AND state='investing'",[id,'gateway:'+result.transferId])
   }})
   if(result.state==='busy')return {state:'busy'}
   return {state:'investing',id}
  }
  check(b.action==='status'&&state==='investing'&&current?.id===id)
  const proof=await journal.lookup(owner,payment)
  if(!proof){
   // No dispatch record survived the preflight lease. Mark only this unsubmitted attempt closed.
   await sql("UPDATE pocket_base_earn_v1 SET active=NULL,state='cancelled' WHERE id=$1 AND state='investing'",[id])
   return {state:'cancelled',id}
  }
  if(proof.state!=='funded')return {state:'investing',id}
  const hash=proof.transactions?.[0] as Hex
  check(proof.transactions?.length===1&&/^0x[a-f0-9]{64}$/.test(hash)&&await rpc.getChainId()===8453)
  const receipt=await rpc.getTransactionReceipt({hash})
  const block=await rpc.getBlock({blockNumber:receipt.blockNumber})
  check(receipt.transactionHash===hash&&block.hash===receipt.blockHash)
  const shares=directShares(vault,wallet,p.gross,receipt)
  const ts=Number(block.timestamp)*1000
  check(Number.isSafeInteger(ts)&&ts>0)
  await sql("UPDATE pocket_base_earn_v1 SET state='completed',active=NULL,hash=$2,settled_ms=$3,share_units=$4 WHERE id=$1 AND state='investing'",[id,hash,ts,String(shares)])
  return {id,state:'completed',direct:true,ts,hash,fee:row.fee,net:gross}
 }
 if(b.action==='fund'){
  check([b.token,b.signature,b.approval,b.userToken].every(v=>typeof v==='string'&&v.length>0))
  check((await listings()).some(v=>eligible(v,vault)))
  check(!current&&state==='quote'&&Number(row.expires)>Date.now()&&await canFundBaseEarn(owner))
  check((await sql("UPDATE pocket_base_earn_v1 SET state='funding',active=owner WHERE id=$1 AND state='quote'",[id])).rowCount===1)
  try{
   await cashSend(owner,{action:'send-confirm',payment:row.payment,recipient:wallet,credit:gross,pocketId:'',sourceChain:row.source,destinationChain:'base',expiresAt:row.expires,token:b.token,signature:b.signature,userToken:b.userToken,approval:b.approval})
  }catch(e){
   if(e instanceof Error&&'unsubmittedPayment' in e&&e.unsubmittedPayment===row.payment){
    await sql("UPDATE pocket_base_earn_v1 SET state='cancelled',active=NULL WHERE id=$1 AND state='funding'",[id])
    return {state:'cancelled'}
   }
  }
  return {state:'funding',id}
 }
 if(state==='completed')return {state,id,ts:Number(row.settled_ms),hash:row.hash,fee:row.fee,...(row.direct?{direct:true}:{}),net:row.direct?gross:String(p.gross-BigInt(row.fee))}
 if(state==='cancelled')return {state,id}
 const draft=withdraw&&['ready','review'].includes(state)
 check(draft?!current:current?.id===id)
 if(b.action==='dismiss'){
  check(['ready','review'].includes(state))
  check((await sql("UPDATE pocket_base_earn_v1 SET state='cancelled',active=NULL WHERE id=$1 AND state IN ('review','ready')",[id])).rowCount===1)
  return {state:'cancelled'}
 }
 if(state==='funding'){
  const result=await cashSend(owner,{action:'send-status',payment:row.payment})
  if(!('state' in result)||result.state!=='sent')return {state:'funding'}
  await sql("UPDATE pocket_base_earn_v1 SET state='ready' WHERE id=$1 AND state='funding'",[id])
  return {id,state:'ready'}
 }
 const circle=await deps.circle()
 if(b.action==='review'){
  check(['ready','review'].includes(state)&&await rpc.getChainId()===8453)
  if(!withdraw){
   check((await listings()).some(v=>eligible(v,vault)))
   if(await rpc.readContract({abi,address:usdc,functionName:'balanceOf',args:[wallet]})<p.gross)return {state:'short'}
  }
  const nonce=randomUUID(),expires=Date.now()+60000
  let result
  try{
   const [rate,estimate]=await Promise.all([readEthUsdcRate(),circle.ownedBatchEstimator(input)])
   if(withdraw&&deps.fastEnabled()){
    const {arc,arcId}=await destination()
    result=await simulateFastEarn(p,rate,estimate,arc,arcId,deps.fastQuote)
   }else{
    check(!withdraw||process.env.POCKET_GATEWAY_BASE_DEPOSIT!=='false')
    result=await simulateEarn({...p,fast:undefined},rate,estimate)
   }
  }catch(error){
   if(error instanceof EarnAmountTooSmall)return {id,state:'too-small'}
   throw error
  }
  const {fee,net}=result
  if(!withdraw)check(await rpc.readContract({abi,address:vaults[vault],functionName:'previewDeposit',args:[net]})>0n)
  check((await sql("UPDATE pocket_base_earn_v1 SET state='review',nonce=$2,expires=$3,fee=$4,fast_plan=$5 WHERE id=$1 AND state IN ('ready','review')",[id,nonce,expires,String(fee),'fast' in result?JSON.stringify(result.fast):null])).rowCount===1)
  return {id,state:'review',nonce,expires,fee:String(fee),net:String(net)}
 }
 const refId='pocket:base-earn:'+row.nonce
 const saveChallenge=async(challengeId:string)=>{
  check(typeof challengeId==='string'&&/^[a-zA-Z0-9_-]{1,256}$/.test(challengeId))
  const saved=await sql("UPDATE pocket_base_earn_v1 SET state='approval',challenge=$2 WHERE id=$1 AND state='creating' AND nonce=$3",[id,challengeId,row.nonce])
  return saved.rowCount===1
 }
 if(state==='creating'&&(b.action==='status'||b.action==='resume')){
  const found=await circle.recoverCircleNativeSendChallenge({...input,refId})
  if(found){
   await saveChallenge(found)
   return {id,state:'pending'}
  }
  // Recovery is read-only until a fresh user approval. Never repeat Gateway funding.
  if(b.action==='status')return {id,state:'approval',nonce:row.nonce,fee:row.fee,net:String(p.gross-BigInt(row.fee))}
 }
 if(b.action==='confirm'||(state==='creating'&&b.action==='resume')){
  check(typeof b.userToken==='string'&&b.userToken.length>0&&b.userToken.length<=8000)
  check(state==='creating'||(state==='review'&&row.nonce===b.nonce))
  if(withdraw&&state==='review')check(await canFundBaseEarn(owner))
  if(state==='creating')check(b.action==='resume'&&row.nonce===b.nonce)
  if(withdraw){
   if(fast){
    const target=await destination()
    if(!deps.fastEnabled()||target.arc!==fast.arc||target.arcId!==fast.arcId||fast.expiry<Date.now()+30000)return {state:'expired'}
   }else check(process.env.POCKET_GATEWAY_BASE_DEPOSIT!=='false')
  }
  if(state==='review'&&Number(row.expires)<=Date.now())return {state:'expired'}
  check(await consumePocketPaymentApproval(b.approval,owner))
  if(state==='review'){
   check((await sql("UPDATE pocket_base_earn_v1 SET state='creating',active=owner WHERE id=$1 AND state='review' AND nonce=$2",[id,row.nonce])).rowCount===1)
  }
  // Circle's request body and idempotency key stay identical across transport retries.
  let challengeId:string|undefined
  try{
   const issued=await circle.createCircleGasStationEvmChallenge({...input,callData:earnBatch(p,BigInt(row.fee)),refId,idempotencyKey:row.nonce})
   challengeId=issued.challengeId
  }catch{return {id,state:'pending'}}
  if(!challengeId||!await saveChallenge(challengeId))return {id,state:'pending'}
  return {id,state:'approval',challengeId}
 }
 check(b.action==='status'||b.action==='resume')
 if(state!=='approval')return {id,state}
 const observed=await circle.readCircleEvmChallenge({...input,challengeId:row.challenge})
 if(observed.status==='awaiting_approval'){
  if(b.action==='resume'&&b.nonce===row.nonce&&await consumePocketPaymentApproval(b.approval,owner))return {id,state:'approval',challengeId:row.challenge}
  return {id,state:'approval',nonce:row.nonce,fee:row.fee,net:String(p.gross-BigInt(row.fee))}
 }
 if(observed.status==='failed'&&'notSubmitted' in observed&&observed.notSubmitted){
  await sql("UPDATE pocket_base_earn_v1 SET state='ready',challenge=NULL,active=CASE WHEN withdraw THEN NULL ELSE owner END WHERE id=$1 AND state='approval' AND challenge=$2",[id,row.challenge])
  return {id,state:'ready'}
 }
 if(!('txHash' in observed)||!observed.txHash)return {state:'pending'}
 const hash=observed.txHash.toLowerCase() as Hex
 check(await rpc.getChainId()===8453)
 const receipt=await rpc.getTransactionReceipt({hash}).catch((error:unknown)=>{
  if(error instanceof Error&&error.name==='TransactionReceiptNotFoundError')return null
  throw error
 })
 if(!receipt)return {state:'pending'}
 const block=await rpc.getBlock({blockNumber:receipt.blockNumber})
 const ts=Number(block.timestamp)*1000
 check(Number.isSafeInteger(ts)&&ts>0)
 if((await rpc.getBlock({blockTag:'finalized'})).number<receipt.blockNumber||block.hash!==receipt.blockHash)return {state:'pending'}
 if(receipt.status==='reverted'){
  await sql("UPDATE pocket_base_earn_v1 SET state='ready',challenge=NULL,active=CASE WHEN withdraw THEN NULL ELSE owner END WHERE id=$1 AND challenge=$2",[id,row.challenge])
  return {id,state:'ready'}
 }
 check(verifyEarn(p,BigInt(row.fee),receipt))
 if(withdraw){
  const proof={wallet,fee:row.fee,recipient:evmGasRecipient({feeRoutingVersion:2}).toLowerCase(),hash,credit:String(p.gross-BigInt(row.fee))}
  const credited=fast?await deps.fastProof({...proof,fast_plan:fast}):await verifyBaseDeposit({...proof,chain:'base'},rpc)
  if(!credited)return {state:'pending'}
 }
 check((await sql("UPDATE pocket_base_earn_v1 SET state='completed',active=NULL,hash=$2,settled_ms=$4,share_units=$5 WHERE id=$1 AND state='approval' AND challenge=$3",[id,hash,row.challenge,ts,String(settledShares(p,receipt))])).rowCount===1)
 return {id,state:'completed',ts,hash,fee:row.fee,net:String(p.gross-BigInt(row.fee))}
}
export default async function baseEarn(req:Request,res:Response){
 res.setHeader('Cache-Control','private, no-store')
 if(process.env.POCKET_BASE_EARN==='false')return res.status(404).json({error:'Earn unavailable.'})
 let owner:string
 try{owner=(await verifiedPrivyUser(req)).userId;check(owner)}catch{return res.status(401).json({error:'Sign in again.'})}
 try{return res.json(await run(owner,req.body))}catch{return res.status(503).json({error:'Could not verify Earn.'})}
}
