import {formatUnits} from 'viem'
import type {PocketMoneyNotice} from '../../src/pocket/lib/pocketMoneyNotification'

export function gatewayCashNotice(row:Record<string,unknown>):PocketMoneyNotice|null{
 const {id,state,credit,hash,credited_ms}=row
 if(state!=='completed'||typeof id!=='string'||!id||typeof hash!=='string'||!/^0x[0-9a-f]{64}$/i.test(hash)||
    typeof credit!=='string'||!/^\d+$/.test(credit)||BigInt(credit)<=0n||!Number.isFinite(Number(credited_ms))||Number(credited_ms)<=0)return null
 const tag='pocket-payment:gateway:'+id
 return {eventId:tag+':completed',tag,title:'Cash added',cashCredit:formatUnits(BigInt(credit),6),
  body:'Your cash balance was topped up.',path:'/activity',occurredAt:Math.floor(Number(credited_ms))}
}
