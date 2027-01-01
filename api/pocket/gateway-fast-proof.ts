import {TransactionReceiptNotFoundError,createPublicClient,http,parseEventLogs,parseAbi,type Hex,type PublicClient,type Address} from 'viem'
import {gateway,arcToken,token,fastHook,type FastPlan} from './gateway-fast-base.js'

const events=parseAbi([
 'event Deposited(address indexed token,address indexed depositor,address indexed sender,uint256 value)',
 'event Transfer(address indexed from,address indexed to,uint256 value)',
 'event MessageSent(bytes message)'
])
const transmitter='0x81d40f21f12a8f0e3252bccb954d722d4c464b64'
const validHash=(v:unknown):v is Hex=>typeof v==='string'&&/^0x[a-f0-9]{64}$/i.test(v)
type Row={sponsored?:true;hash:Hex;wallet:Address;credit:string;fee:string;recipient:string;fast_plan:FastPlan}
const client=(url:string)=>createPublicClient({transport:http(url,{retryCount:0,timeout:4500})})
async function read(path:string){
 const res=await fetch(path,{cache:'no-store',redirect:'error',signal:AbortSignal.timeout(4500)})
 if(!res.ok)throw Error('Deposit verification delayed')
 return res.json()
}
async function indexedReceipt(rpc:PublicClient,hash:Hex){
 try{return await rpc.getTransactionReceipt({hash})}
 catch(error){
  // A forwarded hash may be visible before the destination RPC indexes it.
  if(error instanceof TransactionReceiptNotFoundError)return null
  throw error
 }
}
export async function fastProof(row:Row,request=read,base:PublicClient=client(process.env.PRIVATE_RPC_URL?.trim()||'https://mainnet.base.org'),
 arc:PublicClient=client(process.env.PRIVATE_RPC_URL_ARC_MAINNET?.trim()||'https://rpc.mainnet.arc.io')){
 if(!validHash(row.hash))return null
 const start=Date.now()
 const data=await request('https://iris-api.circle.com/v2/messages/6?transactionHash='+row.hash)
 const forwarded=Date.now()
 if(forwarded-start>=1000)console.info('[gateway] forwarding read ms',forwarded-start)
 const message=data.messages?.length===1?data.messages[0]:null
 if(!message||message.status!=='complete'||!['CONFIRMED','COMPLETE'].includes(message.forwardState)||String(message.decodedMessage?.sourceDomain??message.sourceDomain)!=='6'||String(message.decodedMessage?.destinationDomain??message.destinationDomain)!=='26'||
   !validHash(message.forwardTxHash))return null
 const dest=message.forwardTxHash.toLowerCase() as Hex
 // Once the Arc receipt is available, its finality and canonical block
 // reads need not wait for Base or Gateway. Never poll for an absent receipt.
 const arcProof=async()=>{
  const receipt=await indexedReceipt(arc,dest)
  if(!receipt||receipt.status!=='success'||receipt.transactionHash!==dest||!receipt.blockHash||receipt.blockNumber==null)return null
  const [final,canonical]=await Promise.all([arc.getBlock({blockTag:'finalized'}),arc.getBlock({blockNumber:receipt.blockNumber})])
  if(final.number==null||final.number<receipt.blockNumber||canonical.hash!==receipt.blockHash)return null
  return receipt
 }
 const [source,receipt,baseId,arcId,info]=await Promise.all([
  indexedReceipt(base,row.hash),arcProof(),base.getChainId(),arc.getChainId(),
  request('https://gateway-api.circle.com/v1/info')])
 if(Date.now()-forwarded>=1000)console.info('[gateway] receipt proof reads ms',Date.now()-forwarded)
 if(baseId!==8453||arcId!==5042||!receipt||!source||source.status!=='success'||
  source.transactionHash!==row.hash||!source.blockHash)return null
 const domain=info.domains?.find((d:{domain:number})=>d.domain===26)
 if(domain?.chain!=='Arc'||domain.network!=='Mainnet'||domain.walletContract?.address?.toLowerCase()!==gateway||
  !/^[1-9]\d*$/.test(domain.processedHeight)||BigInt(domain.processedHeight)<receipt.blockNumber)return null
 const logs=(tx:typeof source,address:string)=>tx.logs.filter(l=>!l.removed&&l.address.toLowerCase()===address&&l.transactionHash===tx.transactionHash&&l.blockHash===tx.blockHash)
 const sent=parseEventLogs({abi:events,eventName:'MessageSent',logs:logs(source,transmitter)})
 if(sent.length!==1||!sent[0].args.message.toLowerCase().endsWith(fastHook(row.wallet,row.fast_plan.arc).slice(2).toLowerCase()))return null
 const transfers=parseEventLogs({abi:events,eventName:'Transfer',logs:logs(source,token)})
  .filter(l=>l.args.from.toLowerCase()===row.wallet)
 const gas=BigInt(row.fee)-BigInt(row.fast_plan.providerFee)
 const validFee=row.sponsored?gas===0n:gas>0n&&transfers.filter(l=>l.args.to.toLowerCase()===row.recipient&&l.args.value===gas).length===1
 if(!validFee||
  transfers.reduce((n,l)=>n+l.args.value,0n)!==BigInt(row.credit)+BigInt(row.fee))return null
 const deposited=parseEventLogs({abi:events,eventName:'Deposited',logs:logs(receipt,gateway)})
  .filter(l=>l.args.token.toLowerCase()===arcToken&&l.args.depositor.toLowerCase()===row.fast_plan.arc.toLowerCase())
 return deposited.length===1&&String(deposited[0].args.value)===row.credit?dest:null
}
