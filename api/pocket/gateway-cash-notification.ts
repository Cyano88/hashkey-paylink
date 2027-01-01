import type {PocketActivityRow} from '../../src/pocket/lib/pocketSchemas.js'
import {circleLinkKey,readCircleLink} from '../privy-circle-link.js'
import {formatUnits} from 'viem'
import type {PocketMoneyNotice} from '../../src/pocket/lib/pocketMoneyNotification'

// The destination wallet is authoritative. A send to someone else stays a send.
export async function markCashWithdrawals(owner:string,rows:PocketActivityRow[],lookup=async(network:string)=>
 (await readCircleLink(circleLinkKey(owner,network,'payment')))?.circleWalletAddress){
 const addresses=new Map<string,Promise<string|undefined>>()
 return Promise.all(rows.map(async row=>{
  if(!row.recipient||row.payer!=='Pocket Cash'||!row.providerReference?.startsWith('cash-send:')||
     row.source!=='wallet-withdrawal'||!['solana','arc','base'].includes(row.chain))return row
  if(!addresses.has(row.chain))addresses.set(row.chain,lookup(row.chain).catch(()=>undefined))
  const address=await addresses.get(row.chain)
  if(!address||(row.chain==='solana'?address!==row.recipient:address.toLowerCase()!==row.recipient.toLowerCase()))return row
  return {...row,activityLabel:'Cash withdrawal'}
 }))
}
export function withdrawalNotice(row:PocketActivityRow):PocketMoneyNotice|null{
 if(row.activityLabel!=='Cash withdrawal'||row.paycrestStatus!=='completed'||!row.txHash||!row.recipient||
    !row.providerReference?.startsWith('cash-send:')||!Number.isFinite(row.ts)||row.ts<=0)return null
 const tag='pocket-payment:'+row.providerReference
 const network=row.chain==='solana'?'Solana':row.chain==='arc'?'Arc':'Base'
 return {eventId:tag+':completed',tag,title:'Cash withdrawn',body:row.amount+' USDC added to your '+network+' wallet.',
  path:'/activity?receipt='+encodeURIComponent(row.eventId),occurredAt:row.ts}
}
// Keep at least two decimals without rounding micro-USDC through a float.
function sendAmount(value:string){
 const [whole,part='']=value.split('.')
 return whole+'.'+part.replace(/0+$/,'').padEnd(2,'0')
}
export function cashTransferNotice(row:PocketActivityRow):PocketMoneyNotice|null{
 if(row.activityLabel==='Cash withdrawal')return withdrawalNotice(row)
 if(row.activityLabel!=='Sent'||row.source!=='wallet-withdrawal'||row.payer!=='Pocket Cash'||row.direction!=='out'||
    row.assetSymbol!=='USDC'||!['solana','arc','base'].includes(row.chain)||row.paycrestStatus!=='completed'||
    !row.txHash||!row.recipient||!row.providerReference?.startsWith('cash-send:')||!Number.isFinite(row.ts)||row.ts<=0)return null
 const tag='pocket-payment:'+row.providerReference
 const network=row.chain==='solana'?'Solana':row.chain==='arc'?'Arc':'Base'
 return {eventId:tag+':completed',tag,title:'USDC sent',body:sendAmount(row.amount)+' USDC sent from Pocket Cash on '+network+'.',
  path:'/activity?receipt='+encodeURIComponent(row.eventId),occurredAt:row.ts}
}
export function gatewayCashNotice(row:Record<string,unknown>):PocketMoneyNotice|null{
 const {id,state,credit,hash,credited_ms}=row
 if(state!=='completed'||typeof id!=='string'||!id||typeof hash!=='string'||!/^0x[0-9a-f]{64}$/i.test(hash)||
    typeof credit!=='string'||!/^\d+$/.test(credit)||BigInt(credit)<=0n||!Number.isFinite(Number(credited_ms))||Number(credited_ms)<=0)return null
 const tag='pocket-payment:gateway:'+id
 return {eventId:tag+':completed',tag,title:'Cash added',cashCredit:formatUnits(BigInt(credit),6),
  body:'Your cash balance was topped up.',path:'/activity?receipt='+encodeURIComponent('gateway:'+id),occurredAt:Math.floor(Number(credited_ms))}
}
