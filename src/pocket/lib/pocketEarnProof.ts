import {decodeFunctionData,decodeEventLog,encodeFunctionData,parseAbi,parseUnits,type Hex} from 'viem'
import {preparePocketEarnCall,POCKET_EARN_POOL} from './pocketEarnCalls'
import {POCKET_EARN_ASSETS} from './pocketEarn'

const entryPoint='0x0000000071727de22e5e9d8baf0edac6f37da032'
const entryAbi=parseAbi(['function handleOps((address sender,uint256 nonce,bytes initCode,bytes callData,bytes32 accountGasLimits,uint256 preVerificationGas,bytes32 gasFees,bytes paymasterAndData,bytes signature)[] ops,address beneficiary)','event UserOperationEvent(bytes32 indexed userOpHash,address indexed sender,address indexed paymaster,uint256 nonce,bool success,uint256 actualGasCost,uint256 actualGasUsed)'])
const executeAbi=parseAbi(['function execute(bytes32 mode,bytes executionCalldata)'])
const resultAbi=parseAbi(['event Approval(address indexed owner,address indexed spender,uint256 value)','event Supply(address indexed reserve,address user,address indexed onBehalfOf,uint256 amount,uint16 indexed referralCode)','event Withdraw(address indexed reserve,address indexed user,address indexed to,uint256 amount)'])
type Log={address:string;topics:readonly Hex[];data:Hex}
/** ERC-4337 v0.7 + ERC-7579 single-call default mode observed in Privy sponsorship. Unknown encodings fail closed. */
export function sponsoredEarnProof(input:Parameters<typeof preparePocketEarnCall>[0],tx:{to:string|null;input:Hex;value:bigint},receipt:{status:string;logs?:readonly Log[]}):'success'|'failed'|'unknown'{
 try{
  if(tx.to?.toLowerCase()!==entryPoint||tx.value!==0n)return 'unknown'
  const envelope=decodeFunctionData({abi:entryAbi,data:tx.input})
  if(envelope.functionName!=='handleOps')return 'unknown'
  const owner=input.owner.toLowerCase(),ops=envelope.args[0].filter(op=>op.sender.toLowerCase()===owner)
  if(ops.length!==1)return 'unknown'
  const op=ops[0],call=decodeFunctionData({abi:executeAbi,data:op.callData}),expected=preparePocketEarnCall(input)
  if(call.args[0]!=='0x'+'0'.repeat(64))return 'unknown'
  const packed=call.args[1]
  if(packed.length<106||('0x'+packed.slice(2,42)).toLowerCase()!==expected.to.toLowerCase()||BigInt('0x'+packed.slice(42,106))!==0n||('0x'+packed.slice(106)).toLowerCase()!==expected.data.toLowerCase())return 'unknown'
  if(encodeFunctionData({abi:executeAbi,functionName:'execute',args:call.args}).toLowerCase()!==op.callData.toLowerCase())return 'unknown'
  if(receipt.status==='reverted')return 'failed'
  if(receipt.status!=='success')return 'unknown'
  const outcomes=(receipt.logs||[]).filter(l=>l.address.toLowerCase()===entryPoint).flatMap(l=>{try{const e=decodeEventLog({abi:entryAbi,data:l.data,topics:l.topics as [Hex,...Hex[]],strict:true});return e.eventName==='UserOperationEvent'&&e.args.sender.toLowerCase()===owner&&e.args.nonce===op.nonce?[e.args.success]:[]}catch{return []}})
  if(outcomes.length!==1)return 'unknown'
  if(!outcomes[0])return 'failed'
  const asset=POCKET_EARN_ASSETS.find(a=>a.symbol===input.symbol)!,amount=parseUnits(input.amount,6)
  const proved=(receipt.logs||[]).some(l=>{
   try{
    const e=decodeEventLog({abi:resultAbi,data:l.data,topics:l.topics as [Hex,...Hex[]],strict:true})
    if(input.action==='approve')return l.address.toLowerCase()===asset.address.toLowerCase()&&e.eventName==='Approval'&&e.args.owner.toLowerCase()===owner&&e.args.spender.toLowerCase()===POCKET_EARN_POOL.toLowerCase()&&e.args.value===amount
    if(l.address.toLowerCase()!==POCKET_EARN_POOL.toLowerCase())return false
    if(input.action==='deposit')return e.eventName==='Supply'&&e.args.reserve.toLowerCase()===asset.address.toLowerCase()&&e.args.user.toLowerCase()===owner&&e.args.onBehalfOf.toLowerCase()===owner&&e.args.amount===amount&&e.args.referralCode===0
    return e.eventName==='Withdraw'&&e.args.reserve.toLowerCase()===asset.address.toLowerCase()&&e.args.user.toLowerCase()===owner&&e.args.to.toLowerCase()===owner&&e.args.amount===amount
   }catch{return false}
  })
  return proved?'success':'unknown'
 }catch{return 'unknown'}
}
