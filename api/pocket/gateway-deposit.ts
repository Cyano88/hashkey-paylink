import {encodeFunctionData,isAddress,parseAbi,zeroAddress,type Hex} from 'viem'
import {coversDepositGas} from './gateway-gas-quote.js'
import {nativeFeeToUsdcUnits,readEthUsdcRate} from '../payment-network-fees.js'
import {evmGasRecipient} from '../../src/lib/platformFees.js'
import {circleLinkKey,readCircleLink} from '../privy-circle-link.js'

const baseUsdc='0x833589fcd6edb6e08f4c7c32d4f71b54bda02913'
const gateway='0x77777777dcc4d5a8b6e418fd04d8997ef11000ee'
const abi=parseAbi([
 'function executeBatch((address target,uint256 value,bytes data)[] calls)',
 'function approve(address spender,uint256 amount) returns (bool)',
 'function deposit(address token,uint256 amount)',
 'function transfer(address to,uint256 amount) returns (bool)'
])
function check(value:unknown):asserts value{if(!value)throw Error('Recheck Base deposit')}
export function depositBatch(amount:bigint,fee:bigint,chain:'base'|'arc'='base'){
 const usdc=chain==='arc'?'0x3600000000000000000000000000000000000000':baseUsdc
 const recipient=evmGasRecipient({feeRoutingVersion:2})
 check(isAddress(recipient)&&recipient!==zeroAddress)
 const approve=(value:bigint)=>({target:usdc as Hex,value:0n,data:encodeFunctionData({abi,functionName:'approve',args:[gateway,value]})})
 return encodeFunctionData({abi,functionName:'executeBatch',args:[[
  approve(0n),approve(amount),
  {target:gateway,value:0n,data:encodeFunctionData({abi,functionName:'deposit',args:[usdc,amount]})},
  approve(0n),
  {target:usdc,value:0n,data:encodeFunctionData({abi,functionName:'transfer',args:[recipient,fee]})}
 ]]})
}

const defaults={
 read:readCircleLink,rate:()=>readEthUsdcRate(),now:Date.now,
 available:async(wallet:string,chain:'base'|'arc')=>(await import('../circle-solana-email.js')).gatewayBaseUsdcBalance(wallet,chain),
 estimator:async(input:{chain:'base'|'arc';userToken:string;walletId:string;walletAddress:string})=>
  (await import('../circle-solana-email.js')).ownedBatchEstimator(input),
 simulate:async(params:{chain:'base'|'arc';userToken:string;walletId:string;walletAddress:string;callData:Hex})=>
  (await import('../circle-solana-email.js')).estimateCircleOwnedEvmBatch(params)
}

// The client supplies no recipient or contract data. Simulate only, never request a challenge.
export async function directDepositReview(owner:string,credit:string,userToken:string,deps:Partial<typeof defaults>={},chain:'base'|'arc'='base',fixedDebit=false){
 const d={...defaults,...deps}
 check(owner&&typeof credit==='string'&&/^[1-9][0-9]{0,15}$/.test(credit)&&BigInt(credit)<=BigInt(Number.MAX_SAFE_INTEGER)&&
  typeof userToken==='string'&&userToken.trim()&&userToken.length<=8000)
 const link=await d.read(circleLinkKey(owner,chain,'payment'))
 check(link&&link.privyUserId===owner&&link.chain===chain&&link.purpose==='payment'&&link.circleBlockchain===chain.toUpperCase()&&
  link.circleWalletId&&isAddress(link.circleWalletAddress)&&link.circleWalletAddress!==zeroAddress)
 const walletAddress=link.circleWalletAddress,walletId=link.circleWalletId
 check(!fixedDebit||chain==='arc')
 const budget=BigInt(credit),expires=d.now()+30000
 const [available,rate,estimate]=await Promise.all([
  d.available(walletAddress,chain),chain==='arc'?100_000_000n:d.rate(),
  deps.simulate?undefined:d.estimator({chain,userToken,walletId,walletAddress})
 ])
 check(typeof available==='bigint'&&available>=0n&&typeof rate==='bigint'&&rate>0n)
 let fee=1n
 for(let pass=0;pass<4;pass++){
  const amount=fixedDebit?budget-fee:budget
  if(amount<=0n)return {code:'insufficient'} as const
  if(amount+fee>BigInt(Number.MAX_SAFE_INTEGER))return {code:'cap'} as const
  if(amount+fee>available)return {code:'insufficient'} as const
  check(d.now()<expires)
  const callData=depositBatch(amount,fee,chain)
  const next=nativeFeeToUsdcUnits(estimate?await estimate(callData):await d.simulate({chain,userToken,walletId,walletAddress,callData}),rate)
  const validMs=expires-d.now()
  check(validMs>1000)
  // Only accept a simulated batch whose quoted reimbursement covers its own cost.
  if(next===fee||(fixedDebit&&coversDepositGas(fee,next))){
   return {ok:true,reviewOnly:true,route:chain==='arc'?'arc-direct':'base-direct',credit:String(amount),debit:String(amount+fee),fee:String(fee),validMs} as const
  }
  fee=next
 }
 throw Error('Estimate changed')
}
