import {createHash} from 'node:crypto'
import {getAddress,zeroAddress} from 'viem'

type Wallet={id:string;blockchain:string;accountType?:string;address:string;refId?:string;state?:string}
type PaymentLink={privyUserId:string;chain:string;purpose?:string;circleBlockchain:string;circleWalletId:string;circleWalletAddress:string}
const refId='pocket:polymarket:signer:v1'

// Metadata separates roles. It never proves ownership or authorizes a signature.
export function isMarketSigner(w:Pick<Wallet,'blockchain'|'accountType'|'refId'>){
  return w.blockchain==='MATIC'&&w.accountType==='EOA'&&w.refId===refId
}

function check(ok:unknown):asserts ok {
  if(!ok)throw Error('Verify your market wallet before continuing.')
}

// Only call with the complete, unfiltered Circle user inventory and server payment link.
// No network access or authority to create a wallet, sign, or write a market binding.
export function marketSignerPlan(userId:string,link:PaymentLink,wallets:Wallet[],
  prior?:{walletId:string;address:string},attempt=0){
  check(Number.isSafeInteger(attempt)&&attempt>=0)
  check(userId&&link?.privyUserId===userId&&link.chain==='base'&&link.purpose==='payment'&&
    link.circleBlockchain==='BASE'&&link.circleWalletId&&wallets.length>0&&wallets.length<50&&
    wallets.every(w=>w.id)&&new Set(wallets.map(w=>w.id)).size===wallets.length)
  const base=wallets.find(w=>w.id===link.circleWalletId)
  check(base?.blockchain==='BASE'&&base.accountType==='SCA'&&base.state==='LIVE'&&
    getAddress(base.address)!==zeroAddress&&getAddress(base.address)===getAddress(link.circleWalletAddress))
  const candidates=wallets.filter(w=>w.refId===refId||(w.blockchain==='MATIC'&&w.accountType!=='SCA'))
  check(candidates.length<=1)
  const signer=candidates[0]
  if(signer){
    check(isMarketSigner(signer)&&signer.state==='LIVE')
    const address=getAddress(signer.address)
    check(address!==zeroAddress&&address!==getAddress(base.address)&&
      !wallets.some(w=>w.blockchain==='MATIC'&&w.accountType==='SCA'&&getAddress(w.address)===address))
    if(prior)check(prior.walletId===signer.id&&getAddress(prior.address)===address)
    return {state:'verify' as const,walletId:signer.id,address}
  }
  check(!prior)
  // Same user and role, including after a Base wallet replacement or a lost response.
  const h=createHash('sha256').update(JSON.stringify([refId,userId,attempt])).digest('hex')
  const idempotencyKey=[h.slice(0,8),h.slice(8,12),'4'+h.slice(13,16),'a'+h.slice(17,20),h.slice(20,32)].join('-')
  return {state:'needsApproval' as const,request:{idempotencyKey,blockchains:['MATIC'],accountType:'EOA',
    metadata:[{name:'Pocket prediction markets',refId}]}}
}
