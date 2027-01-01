import PocketStockNetwork from './PocketStockNetwork'
import {useContext as useExchangeContext} from 'react'
import {SwapEntryContext} from './PocketSwapPicker'
import PocketCashAddedSheet from './PocketCashAddedSheet'
import {pocketNativeAsset} from '../lib/pocketNativeAssets'
import { CoinStack, TrendingUp } from './PocketIcons'
import PocketCashIcon from './PocketCashIcon'
import {isCashFunding} from '../lib/pocketCashConversion'
import PocketTransactionSheet, {type PocketTransactionState} from './PocketTransactionSheet'
import PocketActivityReceipt from './PocketActivityReceipt'
import type {PocketActivityRow} from '../models/pocketActivity'

/** Shared Bridge and Swap status presentation. */
export default function PocketExchangeProgressSheet({title,state,statusLabel,amount,detailsRows,onDone,activityRow,handedOff=false}:{handedOff?:boolean;title:string;state:PocketTransactionState;statusLabel:string;amount?:string;detailsRows:Array<[string,string]>;onDone():void;activityRow?:PocketActivityRow}){
 const convert=useExchangeContext(SwapEntryContext)
 const bridge=/bridge/i.test(title)
 if(state==='pending')return null
 const cash=['Cash funding','Cash balance'].includes(title)||Boolean(activityRow&&isCashFunding(activityRow))
 const paidWith=detailsRows.find(([label])=>label==='Paid with')?.[1]||amount||''
 const parts=paidWith.trim().match(/^(.+?)\s+([A-Za-z0-9]+)$/)
 const txHash=detailsRows.find(([label])=>label==='Transaction')?.[1]||''
 const row:PocketActivityRow={source:bridge?'wallet-bridge':'wallet-swap',assetSymbol:parts?.[2]||'USDC',amount:(parts?.[1]||'').replace(/,/g,''),eventId:txHash,txHash,chain:detailsRows.find(([label])=>label==='Network')?.[1]||'',payer:'',memo:'',ts:Date.now(),direction:'out',paycrestStatus:handedOff?'processing':state==='successful'?'confirmed':state==='reversed'?'refunded':'failed'}
 const detail=detailsRows.find(([label])=>label==='Reason')?.[1]
 if(cash&&state==='failed'&&activityRow)return <PocketCashAddedSheet row={activityRow} failure={activityRow.paycrestStatus==='not_submitted'?'Top-up not sent':'Top-up failed'} reason={detail} onDone={onDone}/>
 if(cash&&state==='successful')return <PocketCashAddedSheet row={activityRow||row} onDone={onDone}/>
 const exchange=bridge||/swap/i.test(title)
 const symbol=(activityRow?.assetSymbol||parts?.[2]||'').toUpperCase()
 const logos:Record<string,string>={USDC:'usdc-circle-logo.png',USDT:'usdt.svg',USDT0:'usdt.svg',EURC:'eurc.png',USDG:'usdg.png',USDE:'usde.svg',BNB:'bnb.svg',CELO:'celo-logo.svg',OKB:'okb.png'}
 const iconPath=logos[symbol]?'/brand/'+logos[symbol]:pocketNativeAsset(symbol)?.icon
 const tokenMark=iconPath?<img alt="" src={iconPath} className="object-contain grayscale contrast-200 dark:invert"/>:symbol==='CNGN'?<span className="font-bold">{"\u20A6"}</span>:<CoinStack/>
 return <PocketTransactionSheet footer={title==='Stocks' && state==='successful'?<PocketStockNetwork/>:undefined} headerIcon={title==='Stocks'?<TrendingUp/>:cash?<PocketCashIcon/>:exchange?tokenMark:undefined} title={cash?'Cash balance':convert?'Convert':bridge?'Bridge':exchange?'Swap':title} state={state} statusLabel={cash&&state==='successful'?'Cash added':convert&&bridge?(state==='successful'?'Conversion successful':state==='failed'?(statusLabel==='Bridge not sent'?'Conversion not sent':'Conversion failed'):statusLabel==='Bridging'?'Converting':statusLabel):statusLabel} amount={amount} detail={detail} detailsRows={detailsRows} detailsSheet={onBack=><PocketActivityReceipt row={activityRow||row} onClose={onBack}/>} onDone={onDone}/>
}
