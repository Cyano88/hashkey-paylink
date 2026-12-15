import {pocketExchangeReceiptIdentifiers} from '../lib/pocketExchangeReceiptIdentifiers'
import PocketAmountShimmer from './PocketAmountShimmer'
import type {PocketActivityRow} from '../models/pocketActivity'
import {TokenQuantity} from './PocketCashReviewAmount'
import usePocketIdentity from '../hooks/usePocketIdentity'
import {activityEstimateKey,activityEstimates,rememberActivityEstimate} from '../lib/pocketActivityEstimates'
import {pocketActivitySignedAmount} from '../lib/pocketActivityPresentation'
import {useEffect,useMemo} from 'react'
import {receiptSourceUsdPrice} from '../lib/pocketOperationRecovery'
import PocketTransactionSheet from './PocketTransactionSheet'
import {MoneyText} from '../../components/MoneyText'
import usePocketDisplayCurrency from '../hooks/usePocketDisplayCurrency'
import usePocketFxQuote from '../hooks/usePocketFxQuote'
import {formatPocketFiatAmount} from '../lib/pocketDisplayCurrency'
import PocketCashIcon from './PocketCashIcon'
import PocketBottomSheet from './PocketBottomSheet'
import PocketTransactionDetails from './PocketTransactionDetails'
import {pocketBridgeNetworkLabel} from '../lib/pocketBridgeNetworks'
import type {ReactNode} from 'react'

export default function PocketCashAddedSheet({row,onDone,receiptOnly=false,onBack,failure,reason}:{failure?:"Top-up not sent"|"Top-up failed";reason?:string;row:PocketActivityRow;onDone():void;receiptOnly?:boolean;onBack?():void}){
 const {email}=usePocketIdentity()
 const credit=failure?undefined:row.cashReceivedAmount||(row.destinationAsset==='USDC'?row.receivedAmount:undefined)
 const currency=usePocketDisplayCurrency()
 const asset=row.assetSymbol
 const sourcePrice=useMemo(()=>row.cashInputUsdPrice??receiptSourceUsdPrice(email,row),[email,row])
 const creditRow={...row,amount:credit??'',assetSymbol:'USDC'}
 const headerKey=activityEstimateKey(email,creditRow,'USDC',null,'NGN',pocketActivitySignedAmount(creditRow),currency)
 const lines=[
  {label:'credit',symbol:'USDC',quantity:credit,price:1},
  {label:'input',symbol:asset,quantity:row.amount},
  {label:'fee',symbol:row.feeAsset,quantity:row.feeAmount},
  {label:'nativeFee',symbol:row.cashNativeFeeAsset,quantity:row.cashNativeFee},
 ].map(line=>{
  const price=line.price??(line.symbol===asset&&sourcePrice?sourcePrice:['USDC','USDT'].includes(line.symbol??'')?1:undefined)
  const usd=price&&Number(line.quantity)>0?Number(line.quantity)*price:undefined
  const key=line.label==='credit'?headerKey:JSON.stringify([email,row.chain,row.providerReference||row.txHash||row.eventId,line.label,line.symbol,line.quantity,currency])
  return {...line,key,usd,saved:email?activityEstimates.get(key):undefined}
 })
 const needsRate=currency!=='USDC'&&lines.some(line=>line.usd!==undefined&&!line.saved)
 const fx=usePocketFxQuote(1,needsRate,currency==='UGX'?'UGX':'NGN',false,'USDC')
 const rate=currency==='USDC'?1:fx.quote&&!fx.quote.stale&&fx.quote.expiresAt>Date.now()?fx.quote.rate:undefined
 const amounts=lines.map(line=>line.saved??(rate&&line.usd!==undefined&&Number.isFinite(line.usd*rate)?formatPocketFiatAmount(line.usd*rate,currency==='USDC'?'USD':currency):undefined))
 useEffect(()=>{
  if(!email||!rate)return
  lines.forEach((line,i)=>{const value=amounts[i];if(!line.saved&&value)rememberActivityEstimate(line.key,value)})
 })
 const headline=amounts[failure?1:0]
 const title=failure||'Cash added'
 const fiatHeadline=headline?<MoneyText>{headline.replace(/^[+\u2212]/,'')}</MoneyText>:fx.loading?<PocketAmountShimmer label="Updating cash equivalent"/>:undefined
 const equivalent=!failure&&credit?<span data-cash-headline className="flex flex-col items-center gap-1">
  <TokenQuantity symbol="USDC" amount={credit}/>
  {currency!=='USDC'&&fiatHeadline&&<span className="text-sm font-medium tabular-nums">{fiatHeadline}</span>}
 </span>:fiatHeadline
 const valuedToken=(symbol:string,quantity:string,index:number)=><span className="block text-right"><TokenQuantity symbol={symbol} amount={quantity}/>{(lines[index].usd!==undefined||amounts[index])&&<span data-equivalent-slot className="block min-h-4 text-xs font-normal leading-4 text-gray-500 dark:text-gray-400">{!amounts[index]&&fx.loading?<PocketAmountShimmer label="Updating equivalent"/>:amounts[index]?<MoneyText>{(currency==='USDC'?'':'\u2248 ')+amounts[index]}</MoneyText>:null}</span>}</span>
 if(!receiptOnly)return <PocketTransactionSheet cashTopUp title="Cash balance" state={failure?'failed':'successful'} statusLabel={title} detail={reason} amountContent={equivalent} headerIcon={<PocketCashIcon/>} detailsLabel={failure?'View details':'View'} detailsSheet={back=><PocketCashAddedSheet row={row} receiptOnly failure={failure} reason={reason} onBack={back} onDone={onDone}/>} onDone={onDone}/>
 const rows:Array<[string,ReactNode]>=[['Status',failure||'Completed']]
 if(reason)rows.push(['Reason',reason])
 if(asset&&Number(row.amount)>0)rows.push([failure?'Funding asset':'Topped up with',valuedToken(asset,row.amount,1)])
 if(row.chain)rows.push(['Network',pocketBridgeNetworkLabel(row.chain)])
 const fee=row.feeAsset&&row.feeAmount&&Number(row.feeAmount)>0?valuedToken(row.feeAsset,row.feeAmount,2):null
 const nativeFee=row.cashNativeFeeAsset&&row.cashNativeFee&&Number(row.cashNativeFee)>0?valuedToken(row.cashNativeFeeAsset,row.cashNativeFee,3):null
 if(!failure&&(fee||nativeFee))rows.push(['Fee',<span className="block space-y-1">{fee}{nativeFee}</span>])
 if(row.ts)rows.push(['Date',new Date(row.ts).toLocaleString()])
 if(row.destinationTxHash||row.txHash)rows.push(['Transaction',row.destinationTxHash||row.txHash])
 else if(row.providerReference)rows.push(['Reference',row.providerReference])
 return <PocketBottomSheet title={title} onClose={onBack||onDone} swipeToClose showCloseButton={false}>
  <PocketCashIcon className="mx-auto h-12 w-12"/>
  <h2 className="mt-3 text-center text-base font-semibold">{title}</h2>
  {equivalent&&<p className="mt-2 text-center text-xl font-semibold tabular-nums">{equivalent}</p>}
  {currency!=='USDC'&&!headline&&!fx.loading&&<p className="mt-1 text-center text-xs text-gray-500">Current {currency} rate unavailable</p>}
  <div className="mt-5"><PocketTransactionDetails compact rows={pocketExchangeReceiptIdentifiers(rows)}/></div>
  <button type="button" className="pocket-cta-primary mt-4 w-full" onClick={onBack||onDone}>Done</button>
 </PocketBottomSheet>
}
