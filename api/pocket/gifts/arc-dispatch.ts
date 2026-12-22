import {getAddress,hashTypedData,parseAbi,type Address,type Hex,type PublicClient,type TypedDataDefinition} from 'viem'
import {giftTypedData} from '../../../src/pocket/lib/arcGiftSpec.js'
import type {ArcRecord,ArcDependencies} from './arc-routes.js'
import {arcBurnIntent} from './arc-gateway.js'
import {GiftError} from './types.js'

type Wallet={id:string;address:string;blockchain:string;accountType?:string;state?:string}
export type GiftRail={
 client:Pick<PublicClient,'getChainId'|'getBlockNumber'|'getCode'|'readContract'>
 readWallet(token:string,chain:'arc',id:string):Promise<Wallet|null|undefined>
 consume(token:string,owner:string):Promise<boolean>
 available(address:Address):Promise<bigint>
 // Serialize with all other Pocket Cash operations on this source.
 withSource<T>(address:Address,run:()=>Promise<T>,owner:string):Promise<T>
}
const abi=parseAbi(['function isValidSignature(bytes32 hash,bytes signature) view returns (bytes4)'])
const invalid=():never=>{throw new GiftError(409,'Review this gift again.')}
export async function submitGift(row:ArcRecord,body:Record<string,string>,d:ArcDependencies,rail:GiftRail){
 const {sender,id}=row.bound
 if(!/^0x(?:[a-fA-F0-9]{2}){1,8192}$/.test(body.signature)||!body.userToken||body.userToken.length>8000||
   !/^[A-Za-z0-9_-]{32,160}$/.test(body.approval))return invalid()
 const intent=arcBurnIntent(row,d.handler),digest=hashTypedData(giftTypedData(intent) as TypedDataDefinition)
 const {client}=rail,address=sender.address
 const [wallet,chainId,blockNumber]=await Promise.all([rail.readWallet(body.userToken,'arc',sender.walletId),
   client.getChainId(),client.getBlockNumber({cacheTime:0})])
 if(!wallet||wallet.id!==sender.walletId||wallet.accountType!=='SCA'||wallet.blockchain!=='ARC'||wallet.state!=='LIVE'||
    getAddress(wallet.address)!==address||chainId!==5042||blockNumber<=0n||blockNumber>=BigInt(intent.maxBlockHeight))return invalid()
 const code=await client.getCode({address,blockNumber})
 if(!code||code==='0x'||await client.readContract({address,abi,functionName:'isValidSignature',args:[digest,body.signature as Hex],blockNumber})!=='0x1626ba7e')return invalid()
 return rail.withSource(address,async()=>{
   const status=await d.store.status(id)
   if(status!=='reviewed')return {id,state:status}
   if(await rail.available(address)<BigInt(intent.spec.value)+BigInt(intent.maxFee))
     throw new GiftError(409,'Insufficient Pocket Cash.')
   if(row.reviewUntil<=d.now()||!await rail.consume(body.approval,sender.owner)||row.reviewUntil<=d.now())return invalid()
   // Persist the event scan cursor before any external write. A timeout never permits a second debit.
   if(!await d.store.reserve(id,String(blockNumber)))return {id,state:await d.store.status(id)}
   try{
     const response=await (d.estimateRequest??fetch)('https://gateway-api.circle.com/v1/transfer?enableForwarder=true',{
       method:'POST',redirect:'error',cache:'no-store',headers:{'content-type':'application/json'},
       signal:AbortSignal.timeout(12000),body:JSON.stringify([{burnIntent:intent,signature:body.signature,contractSigner:true}])})
     if(response.ok){
       const result=await response.json()
       if(typeof result?.transferId==='string'&&/^[a-zA-Z0-9_-]{1,128}$/.test(result.transferId))
         {await d.store.track(id,result.transferId);return {id,state:'submitted',dispatch:'accepted'}}
     }else{
       await d.store.response(id,response.status)
       if(response.status===400||response.status===422)return {id,state:'submitted',dispatch:'rejected'}
     }
   }catch{/* The finalized receipt, not the response, settles a gift. */}
   return {id,state:'submitted',dispatch:'unknown'}
 },sender.owner)
}
