import {MoneyText,MoneyAmount} from '../../components/MoneyText'
import PocketBalanceRefresh from './PocketBalanceRefresh'
import {formatPocketAssetAmount} from '../lib/pocketAmountDisplay'
import {formatUnits} from 'viem'
import usePocketIdentity from '../hooks/usePocketIdentity'
import usePocketWallets from '../hooks/usePocketWallets'
import usePocketXLayerStablecoins from '../hooks/usePocketXLayerStablecoins'
import usePocketBscBalances from '../hooks/usePocketBscBalances'
import usePocketNativeBalances from '../hooks/usePocketNativeBalances'
import usePocketEurcBalances from '../hooks/usePocketEurcBalances'
import usePocketStockQuotes from '../hooks/usePocketStockQuotes'
import {stockGasPriceAddress,stockUsde,stockUsdg} from '../lib/pocketXStocksWallet'
import {formatPocketDisplayAmount,formatPocketDollarAmount} from '../lib/pocketMoney'
import PocketAmountShimmer from './PocketAmountShimmer'
type Props={asset:string;network:string}
export function PocketHoldingBalance({asset,quantity,usd,loading=false}:{asset:string;quantity:number|null;usd:number|null;loading?:boolean}){return <div aria-label="Available balance" className="flex min-h-14 items-center justify-between gap-4 rounded-full border border-gray-200 bg-white px-4 py-2 dark:border-[#303030] dark:bg-[#0c0c0c]"><span className="text-xs font-medium text-gray-500 dark:text-gray-400">Available</span><span className="text-right tabular-nums"><span className="block text-sm font-semibold">{quantity===null?loading?<PocketAmountShimmer label="Updating balance"/>:<PocketBalanceRefresh failed={!loading}/>:formatPocketAssetAmount(quantity,asset)+' '+asset}</span>{usd!==null&&Number.isFinite(usd)&&<span className="block text-xs text-gray-500">{'\u2248'} <MoneyAmount currency="USD" amount={formatPocketDollarAmount(usd)}/></span>}</span></div>}
function XLayer({asset}:Props){const w=usePocketXLayerStablecoins(),s=w.displaySnapshot,h=s?.holdings.find(r=>r.asset.symbol===asset),address=asset==='OKB'?stockGasPriceAddress:asset==='USDe'?stockUsde.address.toLowerCase():asset==='USDG'?stockUsdg.address.toLowerCase():'';const prices=usePocketStockQuotes(address?[address]:[]);const units=asset==='USDC'?s?.cash:asset==='USDT'?s?.usdt:asset==='OKB'?s?.gas:h?.units;const quantity=units==null?null:Number(formatUnits(units,['USDC','USDT'].includes(asset)?6:h?.decimals??18));const price=address?prices.quotes[address]?.usd:1;return <PocketHoldingBalance asset={asset} quantity={quantity} usd={quantity===0?0:quantity!==null&&price!==undefined?quantity*price:null} loading={!w.balanceError&&(!s||w.balanceBusy)}/>}
function Bsc({asset}:Props){const w=usePocketBscBalances(),r=w.holdings.find(r=>r.symbol===asset);return <PocketHoldingBalance asset={asset} quantity={r?.known?r.quantity:null} usd={r?.known?r.valueUsd:null} loading={w.busy}/>}
function Circle({asset,network}:Props){const identity=usePocketIdentity(),w=usePocketWallets(identity),native=usePocketNativeBalances({owner:identity.email,getAccessToken:identity.getAccessToken,wallets:w.wallets,enabled:['ETH','POL','SOL'].includes(asset)}),eurc=usePocketEurcBalances({owner:identity.email,getAccessToken:identity.getAccessToken,wallets:w.wallets,enabled:asset==='EURC'});if(['ETH','POL','SOL','EURC'].includes(asset)){const data=asset==='EURC'?eurc:native,r=data.rows.find(r=>r.network===network);return <PocketHoldingBalance asset={asset} quantity={r?.quantity??null} usd={r?.valueUsd??null} loading={data.busy||!w.resolved}/>};const r=w.displayRows.find(r=>r.key===network),q=asset==='USDT'?r?.usdt:r?.known?r.balance:undefined;return <PocketHoldingBalance asset={asset} quantity={q??null} usd={q??null} loading={!w.resolved||w.balanceBusy}/>}
export default function PocketAvailableBalance(p:Props){return p.network==='xlayer'?<XLayer {...p}/>:p.network==='bsc'?<Bsc {...p}/>:<Circle {...p}/>}
