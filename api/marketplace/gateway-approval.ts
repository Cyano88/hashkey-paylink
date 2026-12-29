import {getAddress,type PublicClient} from 'viem'
import {circleLinkKey,readCircleLink} from '../privy-circle-link.js'
import {checkGatewaySignature} from '../pocket/gateway-arc-signature.mjs'
import {consumePocketPaymentApproval} from '../pocket/payment-security.js'
import type {gatewayJournal} from './gateway-journal.js'

const defaults={
 link:readCircleLink,
 wallet:async(token:string,chain:'arc'|'base',id:string)=>(await import('../circle-solana-email.js')).readCircleUserWallet(token,chain,id),
 consume:consumePocketPaymentApproval,
}
type Approval={checkoutId:string;quoteId:string;userToken:string;signature:string;paymentApproval:string}

// Internal only. Call with authenticated owner and server-configured clients.
// Keep signature and userToken out of persisted state, responses and logs.
export function businessApprovalVerifier(journal:ReturnType<typeof gatewayJournal>,
 clients:{base:PublicClient;arc:PublicClient},d=defaults){
 return async function verifyAndReserve(owner:string,input:Approval){
  const {checkoutId,quoteId,userToken,signature,paymentApproval}=input
  if(!owner||!userToken||!paymentApproval||!/^0x(?:[0-9a-f]{2}){1,8192}$/i.test(signature))throw Error('Missing payment approval.')
  const row=await journal.reserve(owner,checkoutId,quoteId,async(digest,domain,expected)=>{
   if(domain!==26&&domain!==6)return false
   const chain=domain===26?'arc':'base'
   const link=await d.link(circleLinkKey(owner,chain,'payment'))
   if(!link||link.privyUserId!==owner||link.chain!==chain||link.purpose!=='payment'||getAddress(link.circleWalletAddress)!==getAddress(expected))return false
   const wallet=await d.wallet(userToken,chain,link.circleWalletId)
   if(!await checkGatewaySignature({owner,link,wallet,digest,signature},clients[chain],chain,true))return false
   return await d.consume(paymentApproval,owner)===true
  })
  return {digest:row.digest,until:row.until,request:[{burnIntentSet:{intents:row.quote.authorization.intents},contractSigner:true,signature}]}
 }
}
