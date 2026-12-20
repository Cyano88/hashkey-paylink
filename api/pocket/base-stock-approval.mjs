import {concatHex,encodeFunctionData,keccak256,numberToHex,parseAbi,size} from 'viem'
import {EVM_PLATFORM_TREASURY} from '../../src/lib/platformFees.js'
import {inspectStockReview,stockPermitData} from './base-stock-review.js'
import {checkGatewaySignature} from './gateway-arc-signature.mjs'
import {baseStocks} from './base-stock-assets.js'

const usdc='0x833589fcd6edb6e08f4c7c32d4f71b54bda02913'
const permit2='0x000000000022d473030f116ddee9f6b43ac78ba3'
const abi=parseAbi(['function executeBatch((address target,uint256 value,bytes data)[] calls)',
 'function approve(address spender,uint256 amount) returns (bool)','function transfer(address to,uint256 amount) returns (bool)'])
function check(ok){if(!ok)throw Error('Stock approval unavailable')}

// Internal only. The caller supplies the original server-retained review, never request JSON.
// reserve must atomically bind the approved order, owner, wallet, funding and stage before each challenge.
export async function stockApprovalStep(saved,session,services){
 const {owner,orderId,side,symbol,inputUnits,platformFeeUsdcUnits,quotedFeeUsdcUnits,
   walletId,review,expected,expiresAt,permitChallengeId,operationKey}=structuredClone(saved)
 const {client,readState,identity,eligible,reserve,sign,simulate,execute}=services
 const buy=side==='buy',stock=baseStocks[symbol]?.address
 const fresh=()=>check(Number.isSafeInteger(expiresAt)&&Date.now()<expiresAt&&
   BigInt(review.permit2.eip712.message.deadline)>BigInt(Math.floor(Date.now()/1000)))
 check(owner&&session.owner===owner&&session.userToken&&walletId&&stock&&orderId&&
   (buy||side==='sell')&&/^[1-9]\d{0,17}$/.test(inputUnits)&&
   /^(0|[1-9]\d{0,35})$/.test(quotedFeeUsdcUnits))
 fresh()
 const fee=buy?BigInt(inputUnits)*30n/10000n:0n
 check(platformFeeUsdcUnits===String(fee)&&expected.fromAmount===String(BigInt(inputUnits)-fee)&&
   expected.fromToken===(buy?usdc:stock)&&expected.toToken===(buy?stock:usdc)&&
   review.permit2.hash===expected.permitHash&&keccak256(review.transaction.data)===expected.calldataHash&&
   review.toAmount===expected.expectedOutputUnits&&review.minToAmount===expected.minimumOutputUnits&&
   BigInt(review.minToAmount)*100n>=BigInt(review.toAmount)*99n)
 check(await eligible(owner,symbol,side)===true)
 const {link,wallet}=await identity(owner,session.userToken,walletId)
 check(link.privyUserId===owner&&link.chain==='base'&&link.purpose==='payment'&&link.circleBlockchain==='BASE'&&
   wallet.id===walletId&&link.circleWalletId===walletId&&wallet.address.toLowerCase()===expected.taker.toLowerCase()&&
   link.circleWalletAddress.toLowerCase()===wallet.address.toLowerCase()&&wallet.blockchain==='BASE'&&
   wallet.state==='LIVE'&&wallet.accountType==='SCA'&&wallet.custodyType==='ENDUSER')
 const binding={orderId,owner,walletId,walletAddress:wallet.address,symbol,side,inputUnits,quotedFeeUsdcUnits,
   platformFeeUsdcUnits,expected,expiresAt,operationKey,permitChallengeId}
 const auth={chain:'base',walletId,walletAddress:wallet.address,userToken:session.userToken}
 const plan=await inspectStockReview(review,expected,readState,BigInt(inputUnits))
 if(plan.needsFunding)return {state:buy?'funding-required':'insufficient-stock'}
 if(!permitChallengeId){
   check(!session.signature&&!session.challengeId)
   const data=stockPermitData(review)
   fresh()
   check(await reserve(structuredClone(binding),'permit')===true)
   fresh()
   const r=await sign({...auth,data,memo:(buy?'Buy ':'Sell ')+symbol})
   check(typeof r?.challengeId==='string'&&r.challengeId.length>0)
   return {state:'permit-approval',challengeId:r.challengeId}
 }
 check(session.challengeId===permitChallengeId&&typeof session.signature==='string'&&
   /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(operationKey))
 const signature=session.signature
 // inspectStockReview already checked this exact snapshot and nonce. Avoid a second RPC multicall.
 check(await checkGatewaySignature({owner,link,wallet,digest:expected.permitHash,signature},client,'base')===true)
 const calls=[]
 const tokenCall=(functionName,args)=>calls.push({target:expected.fromToken,value:0n,data:encodeFunctionData({abi,functionName,args})})
 if(plan.allowancePlan==='reset-then-set-exact')tokenCall('approve',[permit2,0n])
 if(plan.needsAllowance)tokenCall('approve',[permit2,BigInt(plan.approvalUnits)])
 const data=concatHex([review.transaction.data,numberToHex(size(signature),{size:32}),signature])
 calls.push({target:review.transaction.to,value:0n,data})
 if(fee>0n)tokenCall('transfer',[EVM_PLATFORM_TREASURY,fee])
 const callData=encodeFunctionData({abi,functionName:'executeBatch',args:[calls]})
 check(callData.length<=60000)
 fresh()
 const gas=await simulate({...auth,callData})
 check(typeof gas==='string'&&/^\d+(\.\d+)?$/.test(gas)&&Number(gas)>0&&Number.isFinite(Number(gas)))
 fresh()
 check(await reserve(structuredClone(binding),'execution')===true)
 fresh()
 const r=await execute({...auth,callData,refId:'stock:'+operationKey,idempotencyKey:operationKey,beforeIssue:async()=>{fresh()}})
 check(typeof r?.challengeId==='string'&&r.challengeId.length>0)
 return {state:'trade-approval',challengeId:r.challengeId}
}

// Server adapter only. An authenticated order service must supply durable reservation
// and eligibility checks. No transaction fields or destinations come from the phone.
export async function circleBaseStockStep(saved,session,{reserve,eligible}){
 const {createPublicClient,http}=await import('viem')
 const {base}=await import('viem/chains')
 const {circleLinkKey,readCircleLink}=await import('../privy-circle-link.js')
 const {readCircleUserWallet,createStockPermitChallenge,estimateCircleOwnedEvmBatch,
   createCircleGasStationEvmChallenge}=await import('../circle-solana-email.js')
 const client=createPublicClient({chain:base,transport:http(process.env.PRIVATE_RPC_URL?.trim()||'https://mainnet.base.org',{timeout:5000,retryCount:0})})
 return stockApprovalStep(saved,session,{reserve,eligible,client,
   identity:async(owner,userToken,walletId)=>{
     const link=await readCircleLink(circleLinkKey(owner,'base','payment'))
     check(link?.circleWalletId===walletId)
     const wallet=await readCircleUserWallet(userToken,'base',walletId)
     return {link,wallet}
   },
   sign:createStockPermitChallenge,simulate:estimateCircleOwnedEvmBatch,execute:createCircleGasStationEvmChallenge})
}
