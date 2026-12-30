import {parseAbiItem,decodeEventLog,type PublicClient,type Hex} from 'viem'
import {unifiedAccount} from './gateway-unified.js'

const gateway='0x77777777dcc4d5a8b6e418fd04d8997ef11000ee'
const baseUsdc='0x833589fcd6edb6e08f4c7c32d4f71b54bda02913'
const abi=[parseAbiItem('event Deposited(address indexed token,address indexed depositor,address indexed sender,uint256 value)'),
 parseAbiItem('event Transfer(address indexed from,address indexed to,uint256 value)')] as const
type Proof={chain?:'arc'|'base';wallet:string;credit:string;fee:string;recipient:string;hash:Hex}

// A challenge or USDC transfer alone cannot prove a finalized Gateway credit.
export async function verifyBaseDeposit(row:Proof,base:PublicClient,request:typeof fetch=fetch){
 return verifyDeposit(row,base,request)
}

// A service treasury pays the full refund. A later purchase can consume the
// credit, so use its canonical deposit and indexed height, not today's balance.
export async function verifyServiceRefund(wallet:string,sender:string,credit:string,hash:Hex,base:PublicClient,request:typeof fetch=fetch){
 if(![wallet,sender].every(a=>/^0x[a-f0-9]{40}$/.test(a)&&!/^0x0{40}$/.test(a))||sender===wallet||!(/^[1-9][0-9]{0,17}$/).test(credit))return false
 return verifyDeposit({wallet,credit,hash,fee:'0',recipient:''},base,request,sender)
}
async function verifyDeposit(row:Proof,base:PublicClient,request:typeof fetch,treasury?:string){
 const arc=row.chain==='arc',domain=arc?26:6
 const usdc=arc?'0x3600000000000000000000000000000000000000':baseUsdc
 if(await base.getChainId()!==(arc?5042:8453)||!/^0x[0-9a-f]{64}$/.test(row.hash))return false
 const receipt=await base.getTransactionReceipt({hash:row.hash})
 if(receipt.status!=='success'||receipt.transactionHash!==row.hash||!receipt.blockHash)return false
 const head=await base.getBlock({blockTag:'finalized'})
 if(head.number==null||head.number<receipt.blockNumber)return false
 const canonical=await base.getBlock({blockNumber:receipt.blockNumber})
 if(canonical.hash!==receipt.blockHash)return false
 let deposits=0,transfers=0,fees=0
 for(const log of receipt.logs){
  const contract=log.address.toLowerCase()
  if(contract!==gateway&&contract!==usdc)continue
  if(log.removed||log.transactionHash!==row.hash||log.blockHash!==receipt.blockHash)return false
  let decoded
  try{decoded=decodeEventLog({abi,data:log.data,topics:log.topics,strict:true})}catch{continue}
  if(contract===gateway&&decoded.eventName==='Deposited'){
   const a=decoded.args
   if(a.depositor.toLowerCase()!==row.wallet)continue
   if(a.sender.toLowerCase()!==(treasury??row.wallet)||a.token.toLowerCase()!==usdc||String(a.value)!==row.credit)return false
   deposits++
  }
  if(contract===usdc&&decoded.eventName==='Transfer'){
   const a=decoded.args
   if(a.from.toLowerCase()!==(treasury??row.wallet))continue
   if(a.to.toLowerCase()===gateway&&String(a.value)===row.credit)transfers++
   else if(a.to.toLowerCase()===row.recipient&&String(a.value)===row.fee)fees++
   else return false
  }
 }
 if(deposits!==1||transfers!==1||fees!==(treasury?0:1))return false
 const res=await request('https://gateway-api.circle.com/v1/info',{cache:'no-store',redirect:'error',signal:AbortSignal.timeout(4500)})
 if(!res.ok)return false
 const info=await res.json()
 const rows=info.domains.filter((r:{domain:number})=>r.domain===domain)
 const r=rows[0]
 if(rows.length!==1||r.chain!==(arc?'Arc':'Base')||r.network!=='Mainnet'||r.walletContract?.address?.toLowerCase()!==gateway||
  !/^[1-9]\d{0,19}$/.test(r.processedHeight)||BigInt(r.processedHeight)<receipt.blockNumber)return false
 if(treasury)return true
 const cash=await unifiedAccount([{domain,depositor:row.wallet}],request)
 return cash.state==='ready'&&cash.units!==undefined&&BigInt(cash.units)>=BigInt(row.credit)
}
