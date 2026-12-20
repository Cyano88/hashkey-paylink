import {isAddress,zeroAddress,concatHex, keccak256, parseAbiItem, decodeEventLog, padHex, isHash, toEventSelector} from 'viem'
import {directHash} from './base-earn-direct.js'

const minter='0x2222222d7164433c4c09b0b0d809a9b52c04c205'
const token='0x833589fcd6edb6e08f4c7c32d4f71b54bda02913'
const mint=parseAbiItem('event AttestationUsed(address indexed token,address indexed recipient,bytes32 indexed transferSpecHash,uint32 sourceDomain,bytes32 sourceDepositor,bytes32 sourceSigner,uint256 value)')
const purchase=parseAbiItem('event Purchased(bytes32 indexed orderId,address indexed recipient,address indexed stock,uint256 spent,uint256 received,uint256 platformFee)')
const mintTopic=toEventSelector(mint),purchaseTopic=toEventSelector(purchase)
const same=(a,b)=>typeof a==='string'&&typeof b==='string'&&a.toLowerCase()===b.toLowerCase()
function check(ok){if(!ok)throw Error('Stock settlement proof mismatch')}

export function stockOrderId(specs){
 check([1,2].includes(specs.length))
 if(specs.length===1)return directHash(specs[0])
 const base=specs.find(s=>s.sourceDomain===6),arc=specs.find(s=>s.sourceDomain===26)
 check(base&&arc&&base.hookData===arc.hookData)
 return keccak256(concatHex([directHash(base),directHash(arc)]))
}

// Only a trusted server-side quote can supply the specs. Strip hook data and signatures before storage.
export function cashPurchaseMetadata({wrapper,specs,order,stock}){
 check(isAddress(wrapper)&&wrapper!==zeroAddress&&isAddress(order.wallet)&&order.wallet!==zeroAddress&&isAddress(stock))
 check(Number.isSafeInteger(order.deadline)&&order.deadline>0&&/^[1-9]\d{0,14}$/.test(order.inputUnits)&&/^[1-9]\d{0,35}$/.test(order.minimumOutputUnits))
 const gross=BigInt(order.inputUnits)
 check(specs.reduce((n,s)=>n+BigInt(s.value),0n)===gross)
 check(specs.every(s=>s.destinationDomain===6&&same(s.destinationRecipient,padHex(wrapper))&&
  same(s.destinationCaller,padHex(wrapper))&&same(s.destinationToken,padHex(token))&&
  same(s.destinationContract,padHex(minter))&&s.hookData===specs[0].hookData))
 const legs=specs.map(s=>{
   check([6,26].includes(s.sourceDomain)&&same(s.sourceDepositor,s.sourceSigner)&&isHash(s.sourceDepositor)&&BigInt(s.sourceDepositor)>0n&&BigInt(s.value)>0n)
   return {hash:directHash(s),domain:s.sourceDomain,depositor:s.sourceDepositor,value:String(s.value)}
 }).sort((a,b)=>a.domain-b.domain)
 return {network:'base',side:'buy',funding:'gateway-stock',symbol:order.symbol,walletAddress:order.wallet,
   stockAddress:stock,inputUnits:order.inputUnits,minimumOutputUnits:order.minimumOutputUnits,
   cashWrapper:wrapper,cashDeadline:String(order.deadline),cashOrderId:stockOrderId(specs),cashLegs:JSON.stringify(legs)}
}

export async function readCashPurchase(rpc,hash,m,wrapper){
 check(isAddress(wrapper)&&wrapper!==zeroAddress&&same(m.cashWrapper,wrapper)&&isHash(hash)&&BigInt(hash)>0n)
 const legs=JSON.parse(m.cashLegs)
 check(Array.isArray(legs)&&[1,2].includes(legs.length))
 const draws=new Map()
 let sum=0n
 for(const leg of legs){
   check([6,26].includes(leg.domain)&&isHash(leg.depositor)&&isHash(leg.hash)&&BigInt(leg.value)>0n)
   sum+=BigInt(leg.value)
   draws.set(leg.hash,{sourceDomain:leg.domain,sourceDepositor:leg.depositor,sourceSigner:leg.depositor,value:leg.value})
 }
 check(draws.size===legs.length&&(legs.length===1||legs[0].domain===6&&legs[1].domain===26))
 const id=legs.length===1?legs[0].hash:keccak256(concatHex(legs.map(l=>l.hash)))
 const gross=BigInt(m.inputUnits),fee=gross*30n/10000n,stock=m.stockAddress
 const order={wallet:m.walletAddress,deadline:m.cashDeadline,minimumOutputUnits:m.minimumOutputUnits}
 check(same(id,m.cashOrderId)&&gross===sum&&BigInt(order.minimumOutputUnits)>0n&&await rpc.getChainId()===8453)
 const r=await rpc.getTransactionReceipt({hash})
 check(same(r.transactionHash,hash)&&isHash(r.blockHash)&&typeof r.blockNumber==='bigint')
 const head=await rpc.getBlock({blockTag:'finalized'})
 if(typeof head.number!=='bigint'||head.number<r.blockNumber)return {state:'pending'}
 const block=await rpc.getBlock({blockNumber:r.blockNumber})
 check(block.number===r.blockNumber&&same(block.hash,r.blockHash))
 if(r.status==='reverted')return {state:'reverted'}
 check(r.status==='success'&&block.timestamp>0n&&block.timestamp<BigInt(order.deadline))
 let received
 for(const log of r.logs){
  const funding=same(log.address,minter)
  if(!funding&&!same(log.address,wrapper))continue
  check(!log.removed&&same(log.transactionHash,hash)&&same(log.blockHash,r.blockHash)&&log.blockNumber===r.blockNumber)
  const event=funding?mint:purchase
  if(!same(log.topics[0],event===mint?mintTopic:purchaseTopic))continue
  const {args:a}=decodeEventLog({abi:[event],data:log.data,topics:log.topics,strict:true})
  if(funding){
   const s=draws.get(a.transferSpecHash)
   check(s&&same(a.recipient,wrapper)&&same(a.token,token)&&a.sourceDomain===s.sourceDomain&&
    same(a.sourceDepositor,s.sourceDepositor)&&same(a.sourceSigner,s.sourceSigner)&&a.value===BigInt(s.value))
   draws.delete(a.transferSpecHash)
  }else{
   check(!draws.size&&received===undefined&&a.orderId===id&&same(a.recipient,order.wallet)&&
    same(a.stock,stock)&&a.platformFee===fee&&a.spent===gross-fee&&a.received>=BigInt(order.minimumOutputUnits))
   received=a.received
  }
 }
 check(received>0n)
 return {state:'completed',orderId:id,settledAt:String(block.timestamp*1000n),received:String(received),fee:String(fee),hash}
}
