import {bytesToHex,getAddress,serializeTypedData} from 'viem'
import {pocketApiUrl} from './pocketRoutes'

export type CeloReview={orderId:string;rfqId:string;payer:string;merchantCngn:string;debitUsdt:string;expiresAt:string}
type Wallet={address:string;getEthereumProvider:()=>Promise<{request:(args:{method:string;params:any[]})=>Promise<unknown>}>}
export async function pocketCeloReview(order:{id:string;amount:string;expiresAt:string},token:string,wallet:Wallet,signal:AbortSignal,allowProof=true):Promise<CeloReview>{
 const endpoint=pocketApiUrl('/api/v2/checkouts')+'?id='+encodeURIComponent(order.id)+'&action=review-celo-payment'
 async function request(takerProof?:{nonce:string;issuedAt:number;signature:string}){
  const response=await fetch(endpoint,{method:'POST',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},body:JSON.stringify({takerProof}),signal:AbortSignal.any([signal,AbortSignal.timeout(85000)])})
  const data=await response.json()
  if(!response.ok&&data.code!=='wallet_proof_required')throw Object.assign(Error(data.error||'Payment price is unavailable.'),{code:data.code})
  return data
 }
 let data=await request()
 if(data.code==='wallet_proof_required'){
  if(!allowProof)throw Object.assign(Error('Confirm your Celo wallet to see the payment amount.'),{code:'wallet_proof_required'})
  const taker=getAddress(wallet.address), nonce=bytesToHex(crypto.getRandomValues(new Uint8Array(32))),issuedAt=Date.now()
  const provider=await wallet.getEthereumProvider()
  signal.throwIfAborted()
  const signature=await provider.request({method:'eth_signTypedData_v4',params:[taker,serializeTypedData({
   domain:{name:'Textile Taker Control',version:'1',chainId:42220},primaryType:'TakerControl',
   types:{EIP712Domain:[{name:'name',type:'string'},{name:'version',type:'string'},{name:'chainId',type:'uint256'}],TakerControl:[{name:'taker',type:'address'},{name:'chainId',type:'uint256'},{name:'nonce',type:'bytes32'},{name:'issuedAt',type:'uint256'}]},
   message:{taker,chainId:42220n,nonce,issuedAt:BigInt(issuedAt)},
  })]})
  signal.throwIfAborted()
  if(typeof signature!=='string'||!/^0x[0-9a-f]{130}$/i.test(signature))throw Error('Wallet confirmation was cancelled.')
  data=await request({nonce,issuedAt,signature})
 }
 const q=data.review,until=Date.parse(q?.expiresAt)
 if(!data.ok||q?.orderId!==order.id||q.merchantCngn!==order.amount||q.payer?.toLowerCase()!==wallet.address.toLowerCase()||
  !/^rfq_[\w-]{1,96}$/.test(q.rfqId)||typeof q.debitUsdt!=='string'||!/^\d+(\.\d{1,6})?$/.test(q.debitUsdt)||Number(q.debitUsdt)<=0||
  !Number.isFinite(until)||until<=Date.now()||until>Date.parse(order.expiresAt))throw Error('Refresh the payment price to continue.')
 return q
}
