import {pickerAssetVisible} from '../lib/pocketPickerVisibility'
import { networkEnabled } from '../../lib/networkAvailability'
import usePocketCeloPortfolio from '../hooks/usePocketCeloPortfolio'
import {crossBridgeAssets} from '../lib/pocketCrossBridgeAssets'
import PocketAvailableBalance,{PocketHoldingBalance} from '../components/PocketAvailableBalance'
import {pocketReceiveSelector} from '../lib/pocketReceiveStyles'
import {pocketBaseEurcEnabled} from '../lib/pocketEurcRelease'
import usePocketBscBalances from '../hooks/usePocketBscBalances'
import {pocketWalletAssetOptions,pocketNativeAsset} from '../lib/pocketNativeAssets'
import usePocketXLayerStablecoins from '../hooks/usePocketXLayerStablecoins'
import {supportsPocketUsdt} from '../lib/pocketUsdtAssets'
import {pocketUsdtEnabled} from '../lib/pocketBaseUsdt'
import PocketSelect from '../components/PocketSelect'
import { useCallback, useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { QRCodeSVG } from 'qrcode.react'
import { CheckCheck, Copy, Loader2, Wallet } from '../components/PocketIcons'
import PocketFlowHeader from '../components/PocketFlowHeader'
import PocketRouteShell from '../components/PocketRouteShell'
import PocketLoadingState from '../components/PocketLoadingState'
import type { PocketNavTab } from '../components/PocketBottomNav'
import usePocketIdentity from '../hooks/usePocketIdentity'
import usePocketWallets from '../hooks/usePocketWallets'
import usePocketWalletController from '../controllers/usePocketWalletController'
import { POCKET_BASE_PATH, POCKET_ROUTES, pocketPathFor } from '../lib/pocketRoutes'


type CircleDepositNetwork = 'base' | 'arbitrum' | 'solana' | 'arc' | 'ethereum' | 'polygon'
type DepositNetwork = CircleDepositNetwork | 'xlayer' | 'bsc' | 'celo'
const depositNetworks=(asset:string)=>NETWORKS.filter(n=>n.key==='celo'?crossBridgeAssets('celo').some(token=>token.symbol===asset):['USDe','USDG'].includes(asset)&&n.key==='xlayer'||asset==='BNB'&&n.key==='bsc'||asset==='EURC'&&['base','arc'].includes(n.key)||asset==='USDC'||asset==='USDT'&&depositSupportsUsdt(n.key)||!!pocketNativeAsset(asset)&&(pocketNativeAsset(asset)!.networks as readonly string[]).includes(n.key))
const depositSupportsUsdt = (network:string) => network === 'celo' || network === 'bsc' || network === 'xlayer' || supportsPocketUsdt(network)
const NETWORKS = ([
  {key:'bsc',label:'BNB Chain',logo:'/brand/bnb.svg',dark:false},
  {key:'xlayer',label:'X Layer',logo:'/brand/xlayer-logo.svg',dark:false},
  { key: 'ethereum', label: 'Ethereum', logo: '/brand/ethereum-logo.png', dark: false },
  { key: 'polygon', label: 'Polygon', logo: '/brand/polygon-logo.png', dark: false },
  { key: 'base', label: 'Base', logo: '/brand/base-logo.jpeg', dark: false },
  { key: 'arbitrum', label: 'Arbitrum', logo: '/brand/arbitrum-logo.jpeg', dark: false },
  { key: 'arc', label: 'Arc', logo: '/brand/arc-logo.jpeg', dark: true },
  { key: 'solana', label: 'Solana', logo: '/brand/solana-logo.jpeg', dark: true },
  {key:'celo',label:'Celo',logo:'/brand/celo-logo.svg',dark:false},
] as const).filter(item=>networkEnabled(item.key))

function navPath(tab: PocketNavTab) {
  if (tab === 'profile') return POCKET_ROUTES.profile
  if (tab === 'bills') return pocketPathFor({ section: 'bills', view: 'overview' })
  if (tab === 'activity') return POCKET_ROUTES.activity
  return POCKET_ROUTES.home
}

export default function PocketDepositPage({initialNetwork,initialAsset='USDC',embedded=false,onBack}:{initialNetwork?:DepositNetwork;initialAsset?:string;embedded?:boolean;onBack?:()=>void}={}) {
  const bsc = usePocketBscBalances()
  const xlayer = usePocketXLayerStablecoins()
  if (!pickerAssetVisible(initialAsset)||(initialAsset==='POL'&&!networkEnabled('polygon'))||(['CELO','cNGN'].includes(initialAsset)&&!networkEnabled('celo'))) initialAsset='USDC'
  const [asset,setAsset] = useState(initialAsset)
  const navigate = useNavigate()
  const { authenticated, email, getAccessToken } = usePocketIdentity()
  const celo=usePocketCeloPortfolio(authenticated?email:'',xlayer.address||'')
  const celoRow=celo.holdings.find(row=>row.symbol===asset)
  const wallets = usePocketWallets({ authenticated, email, getAccessToken })
  const [network, setNetwork] = useState<DepositNetwork>(() => {
    if(initialAsset==='CELO'||initialAsset==='cNGN')return 'celo'
    if(initialAsset==='EURC')return initialNetwork==='arc'?'arc':'base'

    const preferred = initialNetwork || window.localStorage.getItem('pocket.home.network')
    const saved = networkEnabled(preferred) ? preferred : null
    if (initialAsset === 'USDT' && !depositSupportsUsdt(saved || '')) return 'base'
    return saved === 'celo' && depositNetworks(initialAsset).some(n=>n.key==='celo') ? 'celo' : saved === 'bsc' || saved === 'xlayer' || saved === 'ethereum' || saved === 'polygon' || saved === 'arbitrum' || saved === 'solana' || saved === 'arc' ? saved : 'base'
  })
  const [selected,setSelected]=useState(false)
  const [depositError,setDepositError]=useState('')
  const [opening, setOpening] = useState(false)
  const [copied, setCopied] = useState(false)
  const onWalletReady = useCallback((key: CircleDepositNetwork, wallet: { address: string; walletId?: string; blockchain?: string; updatedAt?: number }) => wallets.setWallets(current => ({ ...current, [key]: wallet })), [wallets.setWallets])
  const controller = usePocketWalletController({ authenticated, email, getAccessToken, onWalletReady })
  const wallet = network === 'bsc' ? (bsc.address ? {address:bsc.address} : undefined) : (network === 'xlayer'||network==='celo') ? (xlayer.address ? {address:xlayer.address} : undefined) : wallets.wallets[network]
  useEffect(() => { if(network!=='celo')window.localStorage.setItem('pocket.home.network', network) }, [network])
  const openWallet = async () => { setOpening(true); try { if(network === 'bsc'){if(!bsc.address)xlayer.retry();await bsc.refresh();} else if(network === 'xlayer'||network==='celo') xlayer.retry(); else await controller.ensureWallet(network) } catch {setDepositError('Could not open wallet. Try again.')} finally { setOpening(false) } }
  const copy = async () => { if (!wallet?.address) return; try { await navigator.clipboard.writeText(wallet.address); setCopied(true); window.setTimeout(() => setCopied(false), 1200) } catch { setDepositError('Could not copy address. Try again.') } }
  if (authenticated && !wallets.resolved) return <PocketLoadingState active="home" />
  const content = <>
    <PocketFlowHeader centered title={'Deposit '+asset} onBack={onBack || (() => navigate(POCKET_BASE_PATH + POCKET_ROUTES.receive))} />
    <section className="space-y-5">
      {!embedded && <PocketSelect buttonClassName={pocketReceiveSelector} ariaLabel="Deposit asset" value={asset} options={[...pocketWalletAssetOptions(pocketUsdtEnabled,true),{value:'BNB',label:'BNB'},{value:'CELO',label:'CELO'},{value:'cNGN',label:'cNGN'},{value:'USDe',label:'USDe'},{value:'USDG',label:'USDG'},...(pocketBaseEurcEnabled?[{value:'EURC',label:'EURC'}]:[])]} onChange={value=>{setAsset(value);setSelected(false);setCopied(false);setDepositError('');if(!depositNetworks(value).some(n=>n.key===network))setNetwork(depositNetworks(value)[0]?.key||'base')}} />}
      <PocketSelect assetStyle ariaLabel="Deposit network" showNetworkBalances={asset==='USDC'||asset==='USDT'} networkBalanceAsset={asset==='USDT'?'USDT':'USDC'} value={selected?network:''} initialOpen={embedded} buttonClassName={pocketReceiveSelector} layer={embedded?170:85} onDismiss={()=>{if(embedded&&!selected)(onBack||(()=>navigate(POCKET_BASE_PATH+POCKET_ROUTES.receive)))()}} placeholder="Select network" options={depositNetworks(asset).map(n=>({value:n.key,label:n.label,...(n.key==='celo'?{holding:{network:'celo',asset,quantity:celoRow?.known?celoRow.quantity:null,valueUsd:celoRow?.valueUsd,unavailable:celo.unavailable}}:{})}))} onChange={value=>{setNetwork(value as DepositNetwork);setSelected(true);setCopied(false);setDepositError('')}}/>
      {selected&&(network==='celo'?<PocketHoldingBalance asset={asset} quantity={celoRow?.known?celoRow.quantity:null} usd={celoRow?.valueUsd??null} loading={!celoRow?.known&&!celo.unavailable}/>:<PocketAvailableBalance asset={asset} network={network}/>)}
      {selected && (wallet?.address ? <div className="mt-7 text-center">
        <div className="mx-auto w-fit rounded-[24px] bg-white p-4"><QRCodeSVG value={wallet.address} size={200} /></div>
        <p className="mt-5 break-all text-xs font-semibold leading-5 text-gray-600 dark:text-gray-300">{wallet.address}</p>
        <button type="button" onClick={() => void copy()} className="pocket-cta-primary mt-5 inline-flex items-center justify-center gap-2 px-6">{copied ? <CheckCheck className="h-4 w-4" /> : <Copy className="h-4 w-4" />}{copied ? 'Copied' : 'Copy address'}</button>
        <p className="mt-4 text-[10px] leading-4 text-gray-500 dark:text-gray-400">Send {asset} on {NETWORKS.find(item => item.key === network)?.label} only.</p>
      </div> : <button type="button" onClick={() => void openWallet()} disabled={opening} className="pocket-cta-primary mt-7 flex w-full items-center justify-center gap-2">{opening ? <Loader2 className="h-4 w-4 animate-spin" /> : <Wallet className="h-4 w-4" />}Open deposit wallet</button>)}
      {pocketNativeAsset(asset)&&<p className="text-center text-xs text-gray-500 dark:text-gray-400">Hold {asset} in your wallet. Payments use USDC or USDT.{asset==='OKB'?' You can also buy stocks with OKB on X Layer.':''}</p>}
      {network==='bsc'&&bsc.unavailable&&<p role="alert" className="mt-4 text-center text-xs text-gray-500">Could not update BNB Chain. Try again.</p>}
      {depositError&&<p role="alert" className="mt-4 text-center text-xs text-gray-500">{depositError}</p>}
    </section>
  </>
  return embedded ? content : <PocketRouteShell active="home" onSelect={tab=>navigate(POCKET_BASE_PATH+navPath(tab))}>{content}</PocketRouteShell>
}
