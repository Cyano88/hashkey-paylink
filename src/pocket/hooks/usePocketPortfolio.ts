import { formatUnits } from 'viem'
import usePocketIdentity from './usePocketIdentity'
import usePocketXLayerStablecoins from './usePocketXLayerStablecoins'
import usePocketStockQuotes from './usePocketStockQuotes'
import { POCKET_EARN_ASSETS } from '../lib/pocketEarn'
import { stockGasAsset, stockGasPriceAddress } from '../lib/pocketXStocksWallet'
import type { PocketAssetHolding } from '../components/PocketAssetsSheet'

// Portfolio values are display-only. Payment flows keep their spendable balances.
export default function usePocketPortfolio() {
  const identity = usePocketIdentity()
  const xlayer = usePocketXLayerStablecoins()
  const snapshot = xlayer.displaySnapshot
  const positions = snapshot?.holdings || []
  const prices = usePocketStockQuotes([...positions.filter(row => row.units > 0n).map(row => row.asset.address), ...(snapshot && snapshot.gas > 0n ? [stockGasPriceAddress] : [])])
  const valued = (units:bigint, decimals:number, address:string) => {
    if (units === 0n) return 0
    const price = prices.displayQuotes[address.toLowerCase()]?.usd
    return price != null && Number.isFinite(price) && price > 0 ? Number(formatUnits(units, decimals)) * price : null
  }
  // Cash and earning tokens share one provider snapshot (or one RPC block on
  // fallback). Never combine a fresh earning position with an older cash read.
  const cashHoldings = xlayer.holdings
  const holdings: PocketAssetHolding[] = [...cashHoldings,
    ...positions.map(row => ({id:(['USDe','USDG'].includes(row.asset.symbol)?'asset:':'stock:') + row.asset.address.toLowerCase(), symbol:row.asset.symbol, icon:row.asset.icon, network:'X Layer', networkIcon:'/brand/xlayer-logo.svg', quantity:Number(formatUnits(row.units,row.decimals)), valueUsd:valued(row.units,row.decimals,row.asset.address), known:true, valueLoading:prices.busy, stale:xlayer.balanceStale || prices.stale})),
    ...(snapshot ? [{id:'xlayer-gas', symbol:stockGasAsset.symbol, icon:stockGasAsset.icon, network:'X Layer', networkIcon:'/brand/xlayer-logo.svg', quantity:Number(formatUnits(snapshot.gas,18)), valueUsd:valued(snapshot.gas,18,stockGasPriceAddress), known:true, valueLoading:prices.busy, stale:xlayer.balanceStale || prices.stale}] : []),
    ...POCKET_EARN_ASSETS.map((asset,index) => {
      const units = !identity.authenticated ? 0n : snapshot?.earn ? [snapshot.earn.usdc,snapshot.earn.usdt][index] : undefined
      const quantity = units == null ? 0 : Number(formatUnits(units,6))
      return {id:'earn:' + asset.symbol, symbol:asset.symbol, icon:asset.symbol==='USDC'?'/brand/usdc-circle-logo.png':'/brand/usdt.svg', network:'Earn on X Layer', networkIcon:'/brand/xlayer-logo.svg', quantity, valueUsd:units == null ? null : quantity, known:units != null}
    }),
  ]
  const complete = !identity.authenticated || Boolean(snapshot?.complete && holdings.every(row => row.known && row.valueUsd != null))
  const unavailable = Boolean(identity.authenticated && !complete && (xlayer.error || xlayer.balanceError || prices.error || (snapshot && !snapshot.earn && !xlayer.balanceBusy)))
  return {balanceScope:xlayer.address||'',balanceBusy:xlayer.balanceBusy||prices.busy,holdings, complete, unavailable, total:holdings.reduce((sum,row) => sum + (row.valueUsd ?? 0),0)}
}
