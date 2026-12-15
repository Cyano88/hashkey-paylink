import {pocketBridgeRecoveryRoute} from './pocketBridgeOperation'
import {activePocketEvmSession,restorePocketWalletSession} from '../controllers/usePocketWalletController'
import {pocketApiUrl} from './pocketRoutes'
import {trackPocketOperation} from './pocketOperationRecovery'

/** Cancel only an unsigned attempt. A hash, saved signature, or completed
 * approval is retained for reconciliation; this function never signs or sends. */
export async function cancelPocketBridge(owner:string,pending:any,getAccessToken:()=>Promise<string|null>):Promise<boolean>{
 if(!pending)return true
 if(pending.txHash||pending.signedTransaction||pending.approvalCompleted)return false
 const q=pending.quote
 const route=pocketBridgeRecoveryRoute(q)
 if(route.kind==='sponsored')return false
 const token=await getAccessToken();if(!token)throw Error('Sign in again to cancel this approval.')
 let circleUserToken:string|undefined
 if(q.rail!=='cross'&&q.source!=='solana'&&q.source!=='bsc'&&q.source!=='xlayer'){
  await restorePocketWalletSession(owner)
  const session=activePocketEvmSession(owner,q.source,pending.walletAddress||q.walletAddress)
  if(!session)throw Error('Reconnect your wallet to cancel this approval.')
  circleUserToken=session.userToken
 }

 const response=await fetch(pocketApiUrl(route.path),{method:'POST',headers:{authorization:'Bearer '+token,'content-type':'application/json'},body:JSON.stringify({action:'cancel',quoteToken:pending.quoteToken,circleUserToken}),signal:AbortSignal.timeout(15_000)})
 const result=await response.json()
 if(!response.ok||!result.ok)throw Error('Could not confirm cancellation. This transfer remains tracked.')
 if(!result.txHash&&['cancelled','not_submitted'].includes(result.status)){trackPocketOperation(owner,'bridge',pending,'cancelled');return true}
 if(result.txHash)trackPocketOperation(owner,'bridge',{...pending,txHash:result.txHash},'processing')
 return false
}
