import type {ReactNode} from 'react'
import PocketConfirmationDetails from './PocketConfirmationDetails'
import PocketSwapPaidWith from './PocketSwapPaidWith'
import type {PocketBridgeReview} from './PocketBridgeTrackingContext'
import {pocketBridgeNetworkLabel} from '../lib/pocketBridgeNetworks'
import {formatPocketAssetAmount} from '../lib/pocketAmountDisplay'
import usePocketCashReviewFiat from '../hooks/usePocketCashReviewFiat'
import PocketCashReviewAmount, {TokenQuantity} from './PocketCashReviewAmount'

export default function PocketCashFundingDetails({quote,amount,network,asset}:{quote:PocketBridgeReview;amount:string;network:string;asset:string}){
 const fiat=usePocketCashReviewFiat(true)
 const token=(value:string)=><PocketSwapPaidWith compact network={network} amount={value} symbol={asset} price={quote.inputUsdPrice} equivalentOverride={fiat.equivalent(value,asset,quote.inputUsdPrice)} equivalentLoading={fiat.loading}/>
 const tokenFee=quote.combinedFee??String(Number(quote.providerFee||0)+Number(quote.fee))
 const celoFee=quote.walletGas?(Number(tokenFee)===0?quote.nativeFee:quote.estimatedFeeCelo):undefined
 return (<PocketConfirmationDetails amount={quote.receive} amountContent={<PocketCashReviewAmount amount={quote.receive} equivalent={fiat.equivalent(quote.receive,'USDC')} loading={fiat.loading}/>} rows={[
    ['Top up with',token(amount)],
    ['Network',pocketBridgeNetworkLabel(network)],
    [celoFee?'Estimated fee':'Fee',celoFee?<span>{formatPocketAssetAmount(celoFee,'CELO')} CELO</span>:<>{token(tokenFee)}{Number(quote.nativeFee)>0&&<span> + {formatPocketAssetAmount(quote.nativeFee!,'CELO')} CELO</span>}</>],
    ...(quote.total?[['Total',token(quote.total)] as [string,ReactNode]]:[]),
    ...(quote.minimumReceive?[['Minimum received',<TokenQuantity symbol="USDC" amount={quote.minimumReceive}/>] as [string,ReactNode]]:[])
   ]}/>)
}
