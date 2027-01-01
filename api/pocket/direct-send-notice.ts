import {createHash} from 'node:crypto'
import {parseUnits} from 'viem'
import type {PocketActivityRow} from '../../src/pocket/models/pocketActivity.js'
import {pocketMoneyNotification} from '../../src/pocket/lib/pocketMoneyNotification.js'

// Correlation only. A reference is never proof of payment.
export function directSendRef(walletId:string,asset:string,to:string,units:string){
  const binding=JSON.stringify([walletId,asset,to.toLowerCase(),units])
  return 'ps1-'+createHash('sha256').update(binding).digest('hex').slice(0,32)
}

export function directSendNotice(rows:PocketActivityRow[], walletId:string, sender:string, reference:string, now:number){
  const matches=rows.filter(row=>{
    if(row.chain!=='base'||row.source!=='wallet-withdrawal'||row.direction!=='out'||row.paycrestStatus!=='confirmed'||
       row.payer?.toLowerCase()!==sender.toLowerCase()||!row.recipient||row.recipient.toLowerCase()===sender.toLowerCase()||
       !/^0x[\da-f]{40}$/i.test(row.recipient)||!['USDC','USDT'].includes(row.assetSymbol||'')||
       !/^\d+(?:\.\d{1,6})?$/.test(row.amount)||!Number.isSafeInteger(row.ts)||row.ts>now||now-row.ts>600000)return false
    return directSendRef(walletId,row.assetSymbol!,row.recipient,parseUnits(row.amount,6).toString())===reference
  })
  return matches.length===1?pocketMoneyNotification(matches[0]):null
}
