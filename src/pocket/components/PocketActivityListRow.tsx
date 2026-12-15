import {stockCashCredit,isStockFundingRow} from '../lib/pocketActivityPresentation'
import {activityEstimates,activityEstimateKey,rememberActivityEstimate} from '../lib/pocketActivityEstimates'
import PocketAmountShimmer from './PocketAmountShimmer'
import {MoneyText} from '../../components/MoneyText'
import {PocketWebPaymentIdentity} from './PocketWebPaymentIdentity'
import {isCashFunding,settledCashCredit} from '../lib/pocketCashConversion'
import usePocketIdentity from '../hooks/usePocketIdentity'
import { useState, useEffect } from 'react'
import type { PocketActivityRow } from '../models/pocketActivity'
import catalogue from '../lib/pocketXStocksCatalog.json'

import { pocketActivityIcon, pocketActivityShortDate } from './pocketActivityIcon'
import { pocketActivityTitle, pocketActivityAction, pocketActivitySignedAmount, pocketActivityVisibleStatus, pocketActivityIsCompletedIncoming } from '../lib/pocketActivityPresentation'
import usePocketDisplayCurrency from '../hooks/usePocketDisplayCurrency'
import usePocketFxQuote from '../hooks/usePocketFxQuote'
import {formatPocketFiatAmount} from '../lib/pocketDisplayCurrency'
import {formatPocketDollarAmount} from '../lib/pocketMoney'

type HomeRate = {currency:string;rate?:number;loading?:boolean}
function PocketActivityDisplayAmount({row,priceUsd,homeRate,pricing}:{homeRate?:HomeRate;row:PocketActivityRow;priceUsd?:number;pricing:boolean}) {
  const credit=stockCashCredit(row)||settledCashCredit(row)
  if(credit)row={...row,amount:credit,assetSymbol:'USDC'}
  const displayCurrency=usePocketDisplayCurrency()
  const asset=(row.assetSymbol||'USDC').toUpperCase()
  const localAmount=row.amountNgn!==undefined&&row.amountNgn!==''&&Number.isFinite(Number(row.amountNgn))?Number(row.amountNgn):null
  const sourceCurrency=row.fiatCurrency==='UGX'?'UGX':row.fiatCurrency==='KES'?'KES':'NGN'
  const stableAsset=asset==='USDC'||asset==='USDT'
  const fxCurrency=localAmount!==null?sourceCurrency:displayCurrency==='UGX'?'UGX':'NGN'
  const needsFx=localAmount!==null&&displayCurrency==='USDC'&&['NGN','UGX'].includes(sourceCurrency)
    ||localAmount===null&&(stableAsset||priceUsd!==undefined)&&displayCurrency!=='USDC'
  const {email}=usePocketIdentity()
  const raw=pocketActivitySignedAmount(row)
  const key=activityEstimateKey(email,row,asset,localAmount,sourceCurrency,raw,displayCurrency)
  const [last,setLast]=useState<{key:string;amount:string}|null>(null)
  const saved=last?.key===key?last.amount:activityEstimates.get(key)
  const sharesHomeRate=localAmount===null && homeRate?.currency===displayCurrency
  const fx=usePocketFxQuote(1,!sharesHomeRate&&!saved&&needsFx,fxCurrency==='UGX'?'UGX':'NGN',true,asset==='USDT'?'USDT':'USDC','on-action')
  const rateForDisplay=sharesHomeRate?homeRate?.rate:fx.quote?.rate
  let amount=pocketActivitySignedAmount(row)
  if(localAmount!==null&&displayCurrency==='USDC'&&fx.quote&&sourceCurrency!=='KES'){
    const usd=localAmount/fx.quote.rate
    amount=(amount.startsWith('+')?'+':amount.startsWith('\u2212')?'\u2212':'')+'$'+formatPocketDollarAmount(usd)
  }else if(localAmount!==null&&displayCurrency===sourceCurrency){
    amount=(amount.startsWith('+')?'+':amount.startsWith('\u2212')?'\u2212':'')+formatPocketFiatAmount(localAmount,sourceCurrency)
  }else if(localAmount===null&&stableAsset&&displayCurrency==='USDC'){
    const match=pocketActivitySignedAmount(row).match(/^([+\u2212]?)(?:USDC|USDT)\s+([\d,]+(?:\.\d+)?)$/i)
    if(match)amount=match[1]+'$'+formatPocketDollarAmount(match[2].replace(/,/g,''))
  }else if(localAmount===null&&stableAsset&&displayCurrency!=='USDC'&&rateForDisplay){
    const match=pocketActivitySignedAmount(row).match(/^([+\u2212]?)(?:USDC|USDT)\s+([\d,]+(?:\.\d+)?)$/i)
    if(match)amount=match[1]+formatPocketFiatAmount(Number(match[2].replace(/,/g,''))*rateForDisplay,displayCurrency)
  }
  if (localAmount === null && (stableAsset || priceUsd !== undefined) && !row.payerFees && !row.refundAmount && row.amount) {
    const currency = displayCurrency === 'USDC' ? 'USD' : displayCurrency
    const rate = currency === 'USD' ? 1 : rateForDisplay
    if (rate && rate > 0) {
      const value = Number(row.amount) * (stableAsset ? 1 : priceUsd!) * rate
      const minimum = currency === 'USD' ? 0.01 : 1
      const sign = amount.match(/^[+\u2212]/)?.[0] ?? ''
      if (Number.isFinite(value) && value >= 0) {
        amount = sign + (value > 0 && value < minimum ? '<' + formatPocketFiatAmount(minimum,currency) : formatPocketFiatAmount(value,currency))
      }
    }
  }
  useEffect(() => {
    if (!email || saved || raw === amount) return
    rememberActivityEstimate(key,amount)
    setLast({key,amount})
  },[email,key,saved,raw,amount])
  if(row.source==='prediction-order'||(row.source==='wallet-withdrawal'&&/prediction/i.test((row.contextLabel||'')+' '+(row.activityLabel||''))))return <MoneyText>{pocketActivitySignedAmount(row)}</MoneyText>
  if(localAmount===null&&!stableAsset&&priceUsd===undefined&&!pricing&&['wallet-deposit','wallet-withdrawal'].includes(row.source||''))return <MoneyText>{raw}</MoneyText>
  if (saved || amount !== raw || (localAmount !== null && displayCurrency === sourceCurrency)) return <MoneyText>{saved || amount}</MoneyText>
  // The list amount uses the selected currency. Reserve its space until that
  // value exists; the row and its receipt still identify the original asset.
  if ((!stableAsset && priceUsd === undefined && localAmount === null && pricing) || fx.loading || (sharesHomeRate && homeRate?.loading && needsFx)) return <PocketAmountShimmer label="Updating activity value" className="w-16"/>
  return <span className="text-xs text-gray-500">Value unavailable</span>

}

export default function PocketActivityListRow({row,onClick,title,priceUsd,pricing=false,homeRate}:{homeRate?:HomeRate;pricing?:boolean;priceUsd?:number;row:PocketActivityRow;onClick:()=>void;title?:string}) {
  const Icon=pocketActivityIcon(row,true),status=pocketActivityVisibleStatus(row)
  const cash=isCashFunding(row)
  const predictionOrder=row.source==='prediction-order'
  const stock = !isStockFundingRow(row) && !cash && row.chain.toLowerCase() === 'xlayer' ? catalogue.assets.find(asset=>asset.symbol.toLowerCase()===row.assetSymbol?.toLowerCase()) : undefined
  const [failedLogo,setFailedLogo]=useState<string|null>(null)
  const webPayment=row.source==='hosted_checkout'||row.settlementType==='hosted_checkout'
  const category = webPayment ? 'Web payment' : pocketActivityAction(row)
  const label = webPayment ? row.merchantName?.trim() || title || pocketActivityTitle(row) : (cash||isStockFundingRow(row)) ? pocketActivityTitle(row) : title || pocketActivityTitle(row)
  return <button type="button" onClick={onClick} data-pocket-transaction-row className="flex min-h-20 w-full items-center gap-3 py-4 text-left">
    {predictionOrder?<span className="flex h-10 w-10 shrink-0 items-center justify-center"><Icon className="h-9 w-9" /></span>:<span className="flex h-10 w-10 shrink-0 items-center justify-center overflow-hidden rounded-full bg-gray-200 text-gray-900 dark:bg-white/[0.07] dark:text-white">{webPayment?<PocketWebPaymentIdentity name={row.merchantName||row.recipient} imageUrl={row.merchantImageUrl}/>:stock?.icon && failedLogo!==stock.icon ? <img src={stock.icon} alt="" loading="lazy" referrerPolicy="no-referrer" onError={()=>setFailedLogo(stock.icon)} className="h-full w-full object-contain" /> : <Icon className="h-5 w-5" />}</span>}
    <span className="min-w-0 flex-1"><span className="block truncate text-sm font-medium text-gray-900 dark:text-white">{label}</span><span className="mt-1 block text-xs text-gray-500 dark:text-gray-400">{category ? category + ' \u00b7 ' : ''}{pocketActivityShortDate(row.ts)}</span></span>
    <span className="min-w-0 max-w-[55%] text-right"><span data-pocket-activity-amount className={`block truncate text-sm font-medium tabular-nums ${pocketActivityIsCompletedIncoming(row) ? 'text-emerald-700 dark:text-emerald-400' : 'text-gray-900 dark:text-white'}`}><PocketActivityDisplayAmount homeRate={homeRate} row={row} priceUsd={priceUsd} pricing={pricing}/></span>{status&&<span className="mt-1 block text-xs capitalize text-gray-500 dark:text-gray-400">{status}</span>}</span>
  </button>
}
