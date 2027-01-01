import type { PocketActivityRow } from '../models/pocketActivity'
import PocketActivityListRow from './PocketActivityListRow'

import usePocketIdentity from '../hooks/usePocketIdentity'
import usePocketWallets from '../hooks/usePocketWallets'
import usePocketPortfolio from '../hooks/usePocketPortfolio'
import usePocketNativeBalances from '../hooks/usePocketNativeBalances'
import usePocketEurcBalances from '../hooks/usePocketEurcBalances'
import usePocketBscBalances from '../hooks/usePocketBscBalances'

type Holding = {symbol:string; quantity:number|null; valueUsd:number|null; status?:string; stale?:boolean; known?:boolean}
type Props = {rows:PocketActivityRow[];onSelect:(row:PocketActivityRow)=>void;title?:(row:PocketActivityRow)=>string|undefined; homeRate?:{currency:string;rate?:number;loading?:boolean}; pricing?:boolean; holdings?:Holding[]}

export default function PocketActivityList(props:Props) {
  if (props.holdings) return <ActivityRows {...props} holdings={props.holdings}/>
  return <ValuedActivityList {...props}/>
}

function ValuedActivityList(props:Props) {
  const identity = usePocketIdentity()
  const wallets = usePocketWallets(identity)
  const input = {owner:identity.authenticated ? identity.email : '', getAccessToken:identity.getAccessToken, wallets:wallets.wallets}
  const native = usePocketNativeBalances(input)
  const euro = usePocketEurcBalances(input)
  const portfolio = usePocketPortfolio()
  const bsc = usePocketBscBalances()
  return <ActivityRows {...props} pricing={native.busy || euro.busy || portfolio.balanceBusy || bsc.busy} holdings={[...native.rows,...euro.rows,...portfolio.holdings,...bsc.holdings]}/>
}

function ActivityRows({rows,onSelect,title,holdings,pricing,homeRate}:Props & {holdings:Holding[]}) {
  const prices = new Map<string,number>()
  for (const holding of holdings) {
    if (holding.stale || holding.status === 'error' || holding.known === false || !holding.quantity || !holding.valueUsd) continue
    const price = holding.valueUsd / holding.quantity
    if (Number.isFinite(price) && price > 0) prices.set(holding.symbol.toUpperCase(),price)
  }
  return <>{rows.map(row=><PocketActivityListRow key={row.eventId+':'+row.txHash} homeRate={homeRate} pricing={pricing} priceUsd={prices.get((row.assetSymbol || 'USDC').toUpperCase())} row={row} title={title?.(row)} onClick={()=>onSelect(row)}/>)}</>
}
