import {getAddress,isAddress,zeroAddress} from 'viem'
import type {CircleLinkRecord} from '../../privy-circle-link.js'

// Resolve only the owner's Arc mainnet payment wallet. Never fall back to Base.
export function arcPaymentWallet(owner:string,link?:CircleLinkRecord|null){
  if(!owner||!link||link.privyUserId!==owner||link.chain!=='arc'||
    (link.purpose??'payment')!=='payment'||link.circleBlockchain!=='ARC'||
    typeof link.circleWalletId!=='string'||!link.circleWalletId.trim()||
    typeof link.circleWalletAddress!=='string'||!isAddress(link.circleWalletAddress)||
    link.circleWalletAddress===zeroAddress)return null
  return {owner,walletId:link.circleWalletId,address:getAddress(link.circleWalletAddress)}
}
