import type {CirclePocketActionRecord} from '../circle-pocket-action-journal.js'

// Presentation only. Never use provisional execution for balances, cost basis or spending.
export function stockDisplay(row:CirclePocketActionRecord){
 const m=row.metadata
 if(row.action!=='wallet.base-stock'||m?.network!=='base')return
 if(row.status==='completed')return m
 if(row.status!=='submitted'||m.funding==='gateway-stock'||!['buy','sell'].includes(m.side)||
    ![m.userOpHash,m.txHash,m.executionBlock].every(v=>/^0x[a-f0-9]{64}$/i.test(v))||
    !/^\d{13}$/.test(m.executedAt)||![m.inputUnits,m.minimumOutputUnits,m.executionStock,m.executionUsdc].every(v=>/^[1-9]\d{0,35}$/.test(v))||
    !/^(0|[1-9]\d{0,35})$/.test(m.executionFee))return
 const buy=m.side==='buy'
 if((buy?m.executionUsdc:m.executionStock)!==m.inputUnits||
    BigInt(buy?m.executionStock:m.executionUsdc)<BigInt(m.minimumOutputUnits)||
    BigInt(m.executionFee)!==(buy?BigInt(m.inputUnits)*30n/10000n:0n))return
 return {...m,filledStockUnits:m.executionStock,settledUsdcUnits:m.executionUsdc,
   platformFeeUsdcUnits:m.executionFee,settledAt:m.executedAt} as typeof m
}

export function filledShares(m:Record<string,string>){
 if(!/^[1-9]\d{0,35}$/.test(m.tradeMultiplier)||!/^[1-9]\d{0,35}$/.test(m.filledStockUnits))return undefined
 const units=BigInt(m.filledStockUnits)*BigInt(m.tradeMultiplier)/10n**18n
 return units>0n?String(units):undefined
}
