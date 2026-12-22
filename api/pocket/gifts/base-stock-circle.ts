import {approveBaseStockGift} from './base-stock-funding.js'

// Called only after a persisted review has passed Pocket payment approval.
// The user challenge authorizes funding only. Scheduled release needs its own gas payer.
export async function createBaseGiftChallenge(
  ...[intent,deployment,state,userToken,simulate,beforeIssue]:[
    Parameters<typeof approveBaseStockGift>[0],Parameters<typeof approveBaseStockGift>[1],
    Parameters<typeof approveBaseStockGift>[2],string,Parameters<typeof approveBaseStockGift>[5],(() => Promise<void>)?
  ]
){
 const {circleLinkKey,readCircleLink}=await import('../../privy-circle-link.js')
 const link=await readCircleLink(circleLinkKey(intent.ownerId,'base','payment'))
 if(!link)throw Error('Missing Base wallet')
 const {createCircleGasStationEvmChallenge}=await import('../../circle-solana-email.js')
 return approveBaseStockGift(intent,deployment,state,link,userToken,simulate,input=>createCircleGasStationEvmChallenge({...input,beforeIssue}))
}
