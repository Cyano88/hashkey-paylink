import {createHash} from 'node:crypto'
import {parseUnits} from 'viem'

// Only the approved source reservation stores this binding, never the credential.
export const cashBinding=(approval:string)=>createHash('sha256').update('pocket-cash-v1:'+approval).digest('hex')
type Source={owner:string;binding:string;wallet:string;units:string;network:string}
type Terms={owner:string;wallet:string;chain:'base'|'arc';credit:string;fee:string;fast:boolean;fixed:boolean;ref?:string}
async function readSource(owner:string,kind:string,id:string):Promise<Source|undefined>{
 if(kind==='sol'){
  const {crossBridgeReservationStore}=await import('./cross-bridge-reservation.js')
  const op=await crossBridgeReservationStore.read(id)
  if(!op||op.ownerId!==owner||op.id!==id||op.source!=='solana'||typeof op.cashBinding!=='string'||typeof op.quoteToken!=='string'||op.state!=='completed')return
  const {openCrossBridgeReview}=await import('./cross-bridge-review.js')
  const {quote}=await openCrossBridgeReview(op.quoteToken,owner,{recovery:true})
  const i=quote.input
  if(quote.id!==id||i.purpose!=='cash'||i.source!=='solana'||i.destination!=='arc'||i.to!=='USDC'||!['SOL','USDC','USDT'].includes(i.from))return
  const proof=op.settlement as {recipient?:string;outcome?:string;amountUnits?:string;hash?:string;token?:{symbol:string;decimals:number};network?:string}|undefined
  if(proof?.outcome!=='completed'||proof.recipient?.toLowerCase()!==i.recipient.toLowerCase()||!proof.hash||proof.network!=='arc'||proof.token?.symbol!=='USDC'||proof.token.decimals!==6||!proof.amountUnits)return
  return {binding:op.cashBinding,owner,wallet:i.recipient,network:'arc',units:proof.amountUnits}
 }
 const {findCirclePocketAction}=await import('../circle-pocket-action-journal.js')
 const action=kind==='swap'?'native-swap':'cash-conversion'
 const record=await findCirclePocketAction(owner,'pocket:'+action+':'+id,'wallet.'+action)
 const m=record?.metadata
 if(record?.ownerId!==owner||record.status!=='completed'||!m?.cashBinding||m.network!=='base'||m.toAsset!=='USDC'||!m.walletAddress||!m.txHash||
   !/^\d{1,10}(?:\.\d{1,6})?$/.test(m.amountOut||''))return
 return {binding:m.cashBinding,owner,wallet:m.walletAddress,network:'base',units:String(parseUnits(m.amountOut,6))}
}
// A fresh PIN may resume the exact settled proceeds, never an arbitrary small debit.
export async function verifiedCashSource(owner:string,wallet:string,chain:'base'|'arc',ref:string,units:string,read=readSource,lookup?:typeof import('../circle-pocket-action-journal.js').findCirclePocketAction){
 const match=chain==='base'?/^(swap|stable):([a-zA-Z0-9_-]{1,128})$/.exec(ref):null
 if(chain==='base'&&!match)return false
 let cctpSource=/^0x[a-fA-F0-9]{64}$/.test(ref)?'base':/^[1-9A-HJ-NP-Za-km-z]{87,88}$/.test(ref)?'solana':null
 if(chain==='arc'&&cctpSource){
  const findCirclePocketAction=lookup??(await import('../circle-pocket-action-journal.js')).findCirclePocketAction
  let row=await findCirclePocketAction(owner,'pocket:bridge:'+cctpSource+':'+ref,'wallet.bridge')
  if(!row&&cctpSource==='base'){
   cctpSource='polygon'
   row=await findCirclePocketAction(owner,'pocket:bridge:polygon:'+ref,'wallet.bridge')
  }
  const m=row?.metadata
  return row?.ownerId===owner&&row.status==='completed'&&m?.gatewayFunding==='true'&&m.destination==='arc'&&m.source===cctpSource&&m.txHash===ref&&(cctpSource==='base'||!!m.destinationTxHash)&&
   /^\d{1,10}(?:\.\d{1,6})?$/.test(m.amount||'')&&String(parseUnits(m.amount,6))===units
 }
 const source=await read(owner,match?.[1]??'sol',match?.[2]??ref)
 return !!source&&source.owner===owner&&source.network===chain&&source.wallet.toLowerCase()===wallet.toLowerCase()&&source.units===units
}
export async function authorizeCashContinuation(value:string,t:Terms,read=readSource,
 consume=async(token:string,owner:string)=>(await import('./payment-security.js')).consumeCashCompletion(token,owner)){
 const match=/^cash:(swap|stable|sol):([a-zA-Z0-9_-]{1,128}):([A-Za-z0-9_-]{32,160})$/.exec(value)
 if(!match)return false
 const [,kind,id,token]=match
 if(kind==='sol'?t.chain!=='arc'||!t.fixed||t.ref!==id:t.chain!=='base'||!t.fast)return false
 const source=await read(t.owner,kind,id)
 if(!source||source.owner!==t.owner||source.network!==t.chain||source.wallet.toLowerCase()!==t.wallet.toLowerCase()||source.binding!==cashBinding(token))return false
 if(BigInt(t.credit)<=0n||BigInt(t.fee)<=0n||BigInt(t.credit)+BigInt(t.fee)!==BigInt(source.units))return false
 return consume(token,t.owner)
}
