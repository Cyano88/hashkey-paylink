import {randomBytes} from 'node:crypto'
import {concatHex,getAddress,hashDomain,hashStruct,hashTypedData,recoverTypedDataAddress,toHex,zeroAddress,zeroHash,type Address,type Hex} from 'viem'
import type {checkDepth} from './polymarket-order-check.js'

type Depth=Awaited<ReturnType<typeof checkDepth>>
type Review={state:string;reason:string;depth:Depth}
const domain={name:'Polymarket CTF Exchange',version:'3',chainId:137n,verifyingContract:getAddress('0xe3333700ca9d93003f00f0f71f8515005f6c00aa')} as const
const types={
 EIP712Domain:[{name:'name',type:'string'},{name:'version',type:'string'},{name:'chainId',type:'uint256'},{name:'verifyingContract',type:'address'}],
 Order:[{name:'salt',type:'uint256'},{name:'maker',type:'address'},{name:'signer',type:'address'},
  {name:'tokenId',type:'uint256'},{name:'makerAmount',type:'uint256'},{name:'takerAmount',type:'uint256'},
  {name:'side',type:'uint8'},{name:'signatureType',type:'uint8'},{name:'timestamp',type:'uint256'},
  {name:'metadata',type:'bytes32'},{name:'builder',type:'bytes32'}],
 TypedDataSign:[{name:'contents',type:'Order'},{name:'name',type:'string'},{name:'version',type:'string'},
  {name:'chainId',type:'uint256'},{name:'verifyingContract',type:'address'},{name:'salt',type:'bytes32'}]
} as const
const orderType='Order('+types.Order.map(x=>x.type+' '+x.name).join(',')+')'
function requireValid(ok:unknown):asserts ok{if(!ok)throw Error('Review this order again.')}

// Construct only from a server-owned review, never a caller-provided typed-data object.
export function orderEnvelope(review:Review,owner:Address,deposit:Address,now=Date.now(),builder:Hex=zeroHash){
 requireValid(/^0x[0-9a-f]{64}$/i.test(builder))
 const wallet=getAddress(deposit),account=getAddress(owner)
 const d=review.depth
 requireValid(wallet!==zeroAddress&&account!==zeroAddress&&account!==wallet&&review.state==='review'&&review.reason==='checked')
 requireValid(Number.isSafeInteger(d.expires)&&now<d.expires&&d.expires<=now+6000&&Number.isSafeInteger(now))
 requireValid((d.side==='BUY'||d.side==='SELL')&&d.makerAmount&&d.takerAmount&&
   [d.makerAmount,d.takerAmount,d.asset,d.limit].every(x=>/^[1-9]\d{0,77}$/.test(x)&&BigInt(x)<1n<<256n))
 const buy=d.side==='BUY',makerAmount=BigInt(d.makerAmount),takerAmount=BigInt(d.takerAmount)
 const limit=BigInt(d.limit)
 requireValid(limit<1000000n&&makerAmount%10000n===0n)
 requireValid(buy?makerAmount>=1000000n&&d.shares===d.takerAmount&&makerAmount*1000000n>=takerAmount*limit&&
    makerAmount*1000000n<takerAmount*(limit+100n):d.shares===d.makerAmount&&makerAmount*limit===takerAmount*1000000n)
 const contents={salt:BigInt(randomBytes(6).readUIntBE(0,6)),maker:wallet,signer:wallet,tokenId:BigInt(d.asset),makerAmount,takerAmount,
   side:buy?0:1,signatureType:3,timestamp:BigInt(now),metadata:zeroHash,builder}
 const typed={domain,types,primaryType:'TypedDataSign' as const,message:{contents,name:'DepositWallet',version:'1',chainId:137n,verifyingContract:wallet,salt:zeroHash}}
 const digest=hashTypedData(typed)
 const orderHash=hashTypedData({domain,types,primaryType:'Order',message:contents})
 const circleData=JSON.parse(JSON.stringify({...typed,domain:{...domain,chainId:137}},(_,v)=>typeof v==='bigint'?String(v):v))
 const expires=Math.min(d.closesAt*1000,now+90000)
 requireValid(expires>now)
 return {account,expires,digest,orderHash,typed,circleData,condition:d.condition,rate:d.rate,limit:d.limit,required:d.required,closesAt:d.closesAt,bookStep:d.bookStep,metaStep:d.metaStep}
}

// Check the original server intent and raw Circle signature before constructing ERC-7739 bytes.
// There is deliberately no relay, credential lookup, or order submission in this adapter.
export async function signedOrder(envelope:ReturnType<typeof orderEnvelope>,signature:Hex,fresh:Review,owner:Address,deposit:Address,now=Date.now()){
 const {typed,account,expires,digest,orderHash}=envelope
 requireValid(now<expires&&now>=Number(typed.message.contents.timestamp)&&/^0x[0-9a-f]{130}$/i.test(signature))
 requireValid(hashTypedData(typed)===digest&&await recoverTypedDataAddress({...typed,signature})===account)
 const contents=typed.message.contents
 const d=fresh.depth
 requireValid(fresh.state==='review'&&fresh.reason==='checked'&&account===getAddress(owner)&&contents.maker===getAddress(deposit))
 requireValid(d.expires>now&&d.expires<=now+6000&&d.closesAt===envelope.closesAt&&now<d.closesAt*1000)
 requireValid(d.condition===envelope.condition&&d.asset===String(contents.tokenId)&&d.makerAmount===String(contents.makerAmount))
 // A finer sell tick near resolution can still represent the exact signed limit.
 const compatible=(before:string,after:string)=>before===after||contents.side===1&&
   ['10000','1000','100'].includes(after)&&BigInt(before)>BigInt(after)&&BigInt(before)%BigInt(after)===0n&&BigInt(envelope.limit)%BigInt(after)===0n
 requireValid(d.rate===envelope.rate&&compatible(envelope.bookStep,d.bookStep)&&compatible(envelope.metaStep,d.metaStep)&&d.required===envelope.required)
 requireValid(d.side===(contents.side===0?'BUY':'SELL')&&BigInt(d.takerAmount??'0')>=contents.takerAmount)
 requireValid(contents.side===0?BigInt(d.limit)<=BigInt(envelope.limit):BigInt(d.limit)>=BigInt(envelope.limit))
 requireValid(hashTypedData({domain,types,primaryType:'Order',message:contents})===orderHash)
 const wrapped=concatHex([signature,hashDomain({domain,types}),hashStruct({types,primaryType:'Order',data:contents}),toHex(orderType),toHex(orderType.length,{size:2})])
 return {orderType:'FOK' as const,deferExec:false,order:{...contents,salt:Number(contents.salt),expiration:'0',side:contents.side===0?'BUY':'SELL',
   makerAmount:String(contents.makerAmount),takerAmount:String(contents.takerAmount),timestamp:String(contents.timestamp),tokenId:String(contents.tokenId),signature:wrapped}}
}
