import {createHash} from 'node:crypto'
import type {Address} from 'viem'
import {circleLinkKey,type readCircleLink} from '../privy-circle-link.js'
export function polygonTestWallet(base:Address){
 return process.env.POCKET_PREDICT_POLYGON!=='false'&&createHash('sha256').update(base.toLowerCase()).digest('hex')==='e0ed7fc852b5c72eb40e097a49cbb24ad4285800d58e817b5ecbf1d9c81bd07b'
}
export async function pocketPolygonAccess(owner:string,read:typeof readCircleLink){
 const link=await read(circleLinkKey(owner,'base','payment'))
 return !!link&&link.privyUserId===owner&&link.chain==='base'&&(link.purpose??'payment')==='payment'&&!!link.circleWalletAddress&&polygonTestWallet(link.circleWalletAddress as Address)
}
