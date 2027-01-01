import {parseUnits,type Address,type Hex} from 'viem'
import {arcSpec,arcTransferHash,type Unquoted} from '../../../src/pocket/lib/arcGiftSpec.js'
export {arcSpec,arcTransferHash,type Unquoted}
import type {ArcRecord} from './arc-routes.js'
import {GiftError} from './types.js'

export type GatewayQuote={hash:Hex;feeUnits:string;height:string}
export async function estimateArcGift(input:Unquoted,handler:Address,request=fetch):Promise<GatewayQuote>{
 const spec=arcSpec(input,handler),hash=arcTransferHash(spec)
 const response=await request('https://gateway-api.circle.com/v1/estimate?enableForwarder=true',{
   method:'POST',redirect:'error',cache:'no-store',headers:{'content-type':'application/json'},
   body:JSON.stringify([{spec}]),signal:AbortSignal.timeout(8000)})
 const unavailable=()=>new GiftError(503,'Unable to check the gift fee. Try again.')
 if(!response.ok)throw unavailable()
 const data=await response.json(),intent=data?.body?.[0]?.burnIntent,f=data?.fees
 if(data?.body?.length!==1||f?.token!=='USDC'||f.perIntent?.length!==1||
    f.perIntent[0]?.domain!==26||f.perIntent[0]?.transferSpecHash!==hash||
    typeof f.total!=='string'||!/^\d{1,9}(\.\d{1,6})?$/.test(f.total)||
    typeof intent?.maxFee!=='string'||! /^[1-9]\d{0,14}$/.test(intent.maxFee)||
    typeof intent.maxBlockHeight!=='string'||! /^[1-9]\d{0,29}$/.test(intent.maxBlockHeight))throw unavailable()
 const fee=parseUnits(f.total,6)
 if(fee<=0n||fee>BigInt(intent.maxFee))throw unavailable()
 return {hash,feeUnits:String(fee),height:intent.maxBlockHeight}
}
// Never forward returned calldata. Rebuild from the stored plan and cap at the reviewed amount.
export function arcBurnIntent(row:ArcRecord,handler:Address){
 const spec=arcSpec(row,handler)
 if(arcTransferHash(spec)!==row.gateway.hash)throw new GiftError(409,'Review this gift again.')
 return {spec,maxBlockHeight:row.gateway.height,maxFee:row.gateway.feeUnits}
}
