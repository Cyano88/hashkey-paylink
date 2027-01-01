import {gatewayCashNotice,markCashWithdrawals,cashTransferNotice} from './gateway-cash-notification.js'
import {cashSendHistory} from './gateway-send-history.js'
import {deliveredPocketPushEvents,pocketPushConfigured,sendPocketPush} from './push-devices.js'
import {localCurrencyProfileRepository} from '../local-currency-profile.js'
import {cashNotificationBody} from './cash-notification-body.js'
import {readPocketPaycrestQuote} from './fx-quote.js'

// Trigger only after the journal commits. The scheduled scan retries missed deliveries.
export function notifyCashOwner(owner:string,id:string){
 if(!owner||!id)return
 void dispatch(owner,id).catch(()=>console.warn('[pocket-cash] notification deferred'))
}
async function dispatch(owner:string,id:string){
 if(!pocketPushConfigured())return
 const send=id.startsWith('cash-send:')
 const event=send?id:'gateway:'+id
 const key='pocket-payment:'+event+':completed'
 if((await deliveredPocketPushEvents(owner,[key])).has(key))return
 if(send){
  const rows=(await cashSendHistory(owner,undefined,true)).filter(row=>row.providerReference===id)
  const [row]=await markCashWithdrawals(owner,rows)
  const notice=row&&cashTransferNotice(row)
  if(notice)await sendPocketPush(owner,notice.eventId,notice)
  return
 }
 const {baseDeposits}=await import('./gateway-base-deposits.js')
 const row=(await baseDeposits.cashEvents(owner)).find(r=>r.id===id)
 const notice=row&&gatewayCashNotice(row)
 if(!notice?.cashCredit)return
 const currency=await localCurrencyProfileRepository.get(owner).then(p=>p?.displayCurrency).catch(()=>undefined)
 const quote=currency==='NGN'||currency==='UGX'?await readPocketPaycrestQuote('1',currency,'USDC').catch(()=>undefined):undefined
 notice.body=cashNotificationBody(notice.cashCredit,currency,quote)
 await sendPocketPush(owner,notice.eventId,notice)
}
