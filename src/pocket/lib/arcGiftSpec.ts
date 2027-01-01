import {concatHex,encodeAbiParameters,encodePacked,getAddress,keccak256,padHex,parseAbiParameters,size,stringToHex,toHex,zeroAddress,type Address,type Hex} from 'viem'
const word=(v:Hex)=>padHex(v,{size:32})
const usdc=word('0x3600000000000000000000000000000000000000')
const executor=word('0xfa7be2f04f3ad4ca969260729c6d45b5625984a7')
export const arcGiftFee=(principal:bigint)=>principal*50n/10000n
export type Unquoted={transferSalt:Hex;bound:{sender:{address:Address};plan:{salt:Hex;bearer:Address;recipient:Address;amount:bigint;count:number;unlock:number;expiry:number}}}
export function arcSpec({bound,transferSalt}:Unquoted,handler:Address){
 const {plan:p,sender}=bound
 if(getAddress(handler)===zeroAddress||getAddress(handler)===sender.address)throw Error('Invalid Arc handler')
 const data=encodeAbiParameters(parseAbiParameters('bytes32,address,address,uint128,uint32,uint64,uint64'),
   [p.salt,p.bearer,p.recipient,p.amount,p.count,BigInt(p.unlock),BigInt(p.expiry)])
 const payload=encodeAbiParameters(parseAbiParameters('uint8,bytes32,address,bytes'),[1,word(sender.address),handler,data])
 const hookData=concatHex([stringToHex('circle-generic-executor',{size:24}),toHex(1,{size:4}),toHex(size(payload),{size:4}),payload]).toLowerCase() as Hex
 const amount=p.amount*BigInt(p.count)
 return {version:1,sourceDomain:26,destinationDomain:26,
   sourceContract:word('0x77777777dcc4d5a8b6e418fd04d8997ef11000ee'),
   destinationContract:word('0x2222222d7164433c4c09b0b0d809a9b52c04c205'),
   sourceToken:usdc,destinationToken:usdc,sourceDepositor:word(sender.address.toLowerCase() as Hex),
   sourceSigner:word(sender.address.toLowerCase() as Hex),destinationRecipient:executor,destinationCaller:executor,
   value:String(amount+arcGiftFee(amount)),salt:transferSalt,hookData}
}
type Spec=ReturnType<typeof arcSpec>
export function arcTransferHash(s:Spec){
 return keccak256(encodePacked(['bytes4','uint32','uint32','uint32','bytes32','bytes32','bytes32','bytes32','bytes32','bytes32','bytes32','bytes32','uint256','bytes32','uint32','bytes'],
  ['0xca85def7',s.version,s.sourceDomain,s.destinationDomain,s.sourceContract,s.destinationContract,s.sourceToken,s.destinationToken,s.sourceDepositor,s.destinationRecipient,s.sourceSigner,s.destinationCaller,BigInt(s.value),s.salt,size(s.hookData),s.hookData]))
}

const field=(type:string,...names:string[])=>names.map(name=>({type,name}))
export function giftTypedData(message:{spec:Spec;maxFee:string;maxBlockHeight:string}){
  return {domain:{name:'GatewayWallet',version:'1'},primaryType:'BurnIntent' as const,message,types:{
   EIP712Domain:field('string','name','version'),BurnIntent:[...field('uint256','maxBlockHeight','maxFee'),...field('TransferSpec','spec')],
   TransferSpec:[...field('uint32','version','sourceDomain','destinationDomain'),...field('bytes32','sourceContract',
    'destinationContract','sourceToken','destinationToken','sourceDepositor','destinationRecipient','sourceSigner','destinationCaller'),
    ...field('uint256','value'),...field('bytes32','salt'),...field('bytes','hookData')]}}
}
