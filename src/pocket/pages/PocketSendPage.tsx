import {pickerAssetVisible} from '../lib/pocketPickerVisibility'
import PocketSendPicker from '../components/PocketSendPicker'
import {PocketRecipientIdentity,useDigitalRecipient,SendAvailable,SendError,sendPresets} from '../components/PocketDigitalRecipient'
import { networkEnabled } from '../../lib/networkAvailability'
import PocketBscSendPage from './PocketBscSendPage'
import {pocketReceiveSelector} from '../lib/pocketReceiveStyles'
import PocketAssetRequestPayment,{type AssetRequestPayment} from './PocketAssetRequestPayment'
import usePocketSendKeypad from '../hooks/usePocketSendKeypad'
import {pocketBaseEurcEnabled} from '../lib/pocketEurcRelease'
import {PocketSendBalance,PocketSendAddress,PocketSendAmount} from '../components/PocketSendFormParts'
import PocketNativeSendPage from './PocketNativeSendPage'
import {pocketNativeAssetsEnabled} from '../lib/pocketNativeAssets'
import PocketAmountKeypad, {pocketAmountKeyDown} from '../components/PocketAmountKeypad'
import usePocketStockWallet from '../hooks/usePocketStockWallet'
import PocketStockWalletActions from '../components/PocketStockWalletActions'
import PocketSelect from '../components/PocketSelect'
import PocketFundingAction from '../components/PocketFundingAction'
import {fundingShortfall,amountExceedsBalance} from '../lib/pocketFundingShortfall'

import PocketAmountShimmer from '../components/PocketAmountShimmer'
import {preparePocketRequestPayment} from '../api/pocketRequestsClient'
import PocketLocalEquivalent from '../components/PocketLocalEquivalent'
import PocketConfirmationDetails from '../components/PocketConfirmationDetails'
import PocketBottomSheet from '../components/PocketBottomSheet'
import PocketTransactionSheet from '../components/PocketTransactionSheet'
import { pocketActivityReceipt } from '../lib/pocketReceipt'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { useLocation, useNavigate, useSearchParams } from 'react-router-dom'
import { PocketRecipientLookup } from '../components/PocketContentSkeletons'
import { Check } from '../components/PocketIcons'
import {formatPocketPaymentAmount} from '../lib/pocketMoney'
import PocketFlowHeader from '../components/PocketFlowHeader'
import PocketLoadingState from '../components/PocketLoadingState'
import PocketRouteShell from '../components/PocketRouteShell'
import PocketSlideAction from '../components/PocketSlideAction'
import type { PocketNavTab } from '../components/PocketBottomNav'
import usePocketActivity from '../hooks/usePocketActivity'
import usePocketIdentity from '../hooks/usePocketIdentity'
import usePocketWallets from '../hooks/usePocketWallets'
import usePocketWalletController, { activePocketEvmSession } from '../controllers/usePocketWalletController'
import usePocketWithdrawalController from '../controllers/usePocketWithdrawalController'
import usePocketPaymentLiquidityController, { type PocketPaymentLiquidityPersistence } from '../controllers/usePocketPaymentLiquidityController'
import { completePocketRequest, readPocketRequestRoute, reconcilePocketRequest, readPocketRequests, startPocketRequestRoute, updatePocketRequestRoute, type PocketRequestItem, type PocketResolvedRecipient } from '../api/pocketRequestsClient'
import { formatPocketDisplayAmount } from '../lib/pocketMoney'
import type { PocketNetwork } from '../lib/pocketSchemas'
import { POCKET_BASE_PATH, POCKET_ROUTES, pocketPathFor } from '../lib/pocketRoutes'

type SendNetwork = 'arc' | 'base' | 'arbitrum' | 'solana' | 'ethereum' | 'polygon'
type RecipientMode = 'pocket' | 'address'
const networkLabel = (network: SendNetwork) => network === 'arc' ? 'Arc' : network === 'ethereum' ? 'Ethereum' : network === 'polygon' ? 'Polygon' : network === 'solana' ? 'Solana' : network === 'arbitrum' ? 'Arbitrum' : 'Base'
function navPath(tab: PocketNavTab) { if (tab === 'profile') return POCKET_ROUTES.profile; if (tab === 'bills') return pocketPathFor({ section: 'bills', view: 'overview' }); if (tab === 'activity') return POCKET_ROUTES.activity; return POCKET_ROUTES.home }

import {SendRecipientContext} from '../components/PocketDigitalRecipient'
import {useRef as useRecipientRef} from 'react'
export default function PocketSendPage() {
 const carried=useRecipientRef<{owner:string;id:string}|null>(null)
 const location=useLocation()
 return <SendRecipientContext.Provider value={carried}><PocketSendRoute key={location.key}/></SendRecipientContext.Provider>
}
function PocketSendRoute() {
  const [params] = useSearchParams()
  if ((!params.get('request')&&!pickerAssetVisible(params.get('asset')||'',params.get('network')||undefined)) || !networkEnabled(params.get('network')) || (params.get('asset') === 'POL' && !networkEnabled('polygon')) || (['CELO','cNGN'].includes(params.get('asset') || '') && !networkEnabled('celo'))) {
    return <main className="p-6" role="alert">This network is unavailable. Go back and choose another network.</main>
  }
  if(params.get('network')==='bsc'&&params.get('mode')==='address'&&!params.get('request'))return <PocketBscSendPage/>
  if(params.get('request'))return <PocketAssetRequestPayment circle={<PocketCircleSendPage/>} xlayer={payment=><PocketXLayerStablecoinSend payment={payment}/>}/>
  if(pocketBaseEurcEnabled&&params.get('asset')==='EURC'&&params.get('mode')==='address'&&!params.get('request'))return <PocketNativeSendPage/>
  if(!pocketNativeAssetsEnabled&&['ETH','POL','SOL','OKB'].includes(params.get('asset')||''))return <PocketNativeSendUnavailable/>
  if(pocketNativeAssetsEnabled&&params.get('mode')==='address'&&!params.get('request')&&['ETH','POL','SOL'].includes(params.get('asset')||''))return <PocketNativeSendPage/>
  return params.get('network') === 'xlayer' && params.get('mode') === 'address' && !params.get('request') ? <PocketXLayerStablecoinSend key={params.toString()}/> : <PocketCircleSendPage key={params.toString()}/>
}
function PocketNativeSendUnavailable(){
  const navigate=useNavigate()
  return <PocketRouteShell active="home" refreshEnabled={false} onSelect={()=>navigate(POCKET_BASE_PATH+POCKET_ROUTES.home)}><PocketFlowHeader centered title="Send" onBack={()=>navigate(POCKET_BASE_PATH+POCKET_ROUTES.transfer)}/><p className="text-sm text-gray-500">Native transfers are not available yet.</p></PocketRouteShell>
}
function PocketXLayerStablecoinSend({payment}:{payment?:AssetRequestPayment}={}) {
  const wallet = usePocketStockWallet()
  const navigate = useNavigate()
  const [params] = useSearchParams()
  if (!networkEnabled(params.get('network')) || (params.get('asset') === 'POL' && !networkEnabled('polygon')) || (['CELO','cNGN'].includes(params.get('asset') || '') && !networkEnabled('celo'))) {
    return <main className="p-6" role="alert">This network is unavailable. Go back and choose another network.</main>
  }
  const sendAsset=payment?.request.asset||params.get('asset')
  const stocksOnly = !payment && params.get('category')==='stocks'
  const nativeOnly = !stocksOnly && (pocketNativeAssetsEnabled||!!payment) && sendAsset==='OKB'
  return <PocketRouteShell active="home" fixedPage refreshEnabled={false} onSelect={tab => navigate(POCKET_BASE_PATH + navPath(tab))}>
    <PocketFlowHeader centered title={payment?"Pay request":stocksOnly?"Send stocks":"Send"} onBack={() => navigate(POCKET_BASE_PATH + POCKET_ROUTES.transfer)}/>
    <PocketStockWalletActions payment={payment} assetSelector={!stocksOnly?<PocketSendPicker asset={nativeOnly?'OKB':sendAsset||'USDC'} network="xlayer" disabled={!!payment||wallet.busy||wallet.uncertain}/>:undefined} networkSelector={stocksOnly&&<div className="space-y-2.5"><p className="text-xs font-semibold text-gray-500 dark:text-gray-400">Network</p><PocketSelect assetStyle buttonClassName={pocketReceiveSelector} ariaLabel="Send network" showNetworkBalances={!nativeOnly&&!stocksOnly&&!['USDe','USDG'].includes(sendAsset||'')} networkBalanceAsset={sendAsset==='USDT'?'USDT':'USDC'} disabled={!!payment||wallet.busy||wallet.uncertain} value="xlayer" options={(nativeOnly || stocksOnly || ['USDe','USDG'].includes(sendAsset||'') ? ['xlayer'] : ['base','arbitrum','solana','ethereum','polygon',...(sendAsset==='USDT'?[]:['arc']),'xlayer','bsc']).filter(networkEnabled).map(value=>({value,label:value==='bsc'?'BNB Chain':value==='xlayer'?'X Layer':networkLabel(value as SendNetwork)}))} onChange={network=>{if(stocksOnly||nativeOnly||['USDe','USDG'].includes(sendAsset||''))return;navigate(POCKET_BASE_PATH+POCKET_ROUTES.send+'?'+new URLSearchParams({mode:'address',network,asset:sendAsset==='USDT'?'USDT':'USDC'}))}}/></div>} key={stocksOnly?'stocks':nativeOnly?'native':sendAsset||'USDC'} wallet={wallet} view="send" stablecoinsOnly={!nativeOnly&&!stocksOnly} nativeOnly={nativeOnly} stocksOnly={stocksOnly}/>
  </PocketRouteShell>
}
function PocketCircleSendPage() {
 const sendKeypad=usePocketSendKeypad()
  const navigate = useNavigate()
  const [searchParams] = useSearchParams()
  const requestId = searchParams.get('request')?.trim() ?? ''
  const preparedRecipient = requestId ? '' : searchParams.get('recipient')?.trim() ?? ''
  const preparedMode: RecipientMode = !requestId && searchParams.get('mode') === 'address' ? 'address' : 'pocket'
  const preparedAmount = requestId ? '' : searchParams.get('amount')?.trim() ?? ''
  const preparedNetwork = requestId ? '' : searchParams.get('network')?.trim().toLowerCase() ?? ''
  const { authenticated, email, getAccessToken } = usePocketIdentity()
  const wallets = usePocketWallets({ authenticated, email, getAccessToken })
  const activity = usePocketActivity({ authenticated, email, enabled: false, getAccessToken })
  const [network, setNetworkState] = useState<SendNetwork>(() => { if (preparedNetwork === 'arc' || preparedNetwork === 'ethereum' || preparedNetwork === 'polygon' || preparedNetwork === 'arbitrum' || preparedNetwork === 'solana' || preparedNetwork === 'base') return preparedNetwork; const storedNetwork = window.localStorage.getItem('pocket.home.network'); const saved = networkEnabled(storedNetwork) ? storedNetwork : null; return saved === 'arc' || saved === 'ethereum' || saved === 'polygon' || saved === 'arbitrum' || saved === 'solana' ? saved : 'base' })
  const [selectedAsset, setAsset] = useState<'USDC' | 'USDT'>(()=>searchParams.get('asset')==='USDT'?'USDT':'USDC')
  const asset = selectedAsset
  const mode: RecipientMode = requestId ? 'pocket' : 'address'
  const [pocketId,setPocketId]=useState('')
  const [resolved, setResolved] = useState<PocketResolvedRecipient | null>(null)
  const resolving=false
  const [resolveError, setResolveError] = useState('')
  const [paymentRequest, setPaymentRequest] = useState<PocketRequestItem | null>(null)
  const [requestLoading, setRequestLoading] = useState(Boolean(requestId))
  const [requestError, setRequestError] = useState('')
  const [resultDismissed, setResultDismissed] = useState(false)
  const [reviewOpen, setReviewOpen] = useState(false)
  const [reviewPreparing, setReviewPreparing] = useState(false)
  const [approvalBusy, setApprovalBusy] = useState(false)
  const [attemptedAt, setAttemptedAt] = useState(0)
  const [requestCheckedHash, setRequestCheckedHash] = useState('')
  const [requestConfirmed, setRequestConfirmed] = useState(false)
  const [requestAccepted, setRequestAccepted] = useState(() => requestId ? window.localStorage.getItem(`pocket.request.accepted.${requestId}`) === 'true' : false)
  const [paymentTxHash, setPaymentTxHash] = useState(() => requestId ? window.localStorage.getItem(`pocket.request.payment.${requestId}`) ?? '' : '')
  const onWalletReady = useCallback((key: PocketNetwork, wallet: { address: string; walletId?: string; blockchain?: string; updatedAt?: number }) => wallets.setWallets(current => ({ ...current, [key]: wallet })), [wallets.setWallets])
  const walletController = usePocketWalletController({ authenticated, email, getAccessToken, onWalletReady })
  const balanceRow = wallets.rows.find(row => row.key === network)
  const balance = (asset === 'USDT' ? balanceRow?.usdt : balanceRow?.balance) ?? 0
  const displayBalance = wallets.displayRows?.find(row => row.key === network)
  const balanceKnown = asset === 'USDT' ? typeof displayBalance?.usdt === 'number' : Boolean(displayBalance?.known)
  const shownBalance = (asset === 'USDT' ? displayBalance?.usdt : displayBalance?.balance) ?? 0
  const balanceStale = asset === 'USDT' ? displayBalance?.usdtStale : displayBalance?.stale
  const send = usePocketWithdrawalController({ asset, owner: email, chargeFees: !requestId, network, networkLabel: networkLabel(network), wallet: wallets.wallets[network], balance, resetKey: `${asset}:${network}:${mode}:${requestId || 'direct'}`, restoreOperations: Boolean(requestId) || mode === 'address', operationContext: requestId ? `request:${requestId}` : 'send', allowLegacyOperation: Boolean(requestId && requestAccepted), ensureWallet: walletController.ensureWallet, getEvmSession: walletController.getEvmSession, getSolanaSession: walletController.getSolanaSession, getAccessToken, refreshBalances: wallets.refreshBalances, clearExternalError: () => { wallets.setError(''); setResolveError('') }, onActivity: () => void activity.refresh(), onTracked:()=>navigate(POCKET_BASE_PATH+POCKET_ROUTES.activity) })  // Agent Hash task preparation is applied once; later edits belong to the user.
  useEffect(() => {
    if (requestId) return
    if (preparedAmount && !send.amount) send.setAmount(preparedAmount)
    if (preparedMode === 'address' && preparedRecipient && !send.address) send.setAddress(preparedRecipient)
  }, []) // eslint-disable-line react-hooks/exhaustive-deps
  const routePersistence = useMemo<PocketPaymentLiquidityPersistence | undefined>(() => requestId ? ({
    read: accessToken => readPocketRequestRoute(accessToken, requestId),
    start: (accessToken, route) => startPocketRequestRoute(accessToken, requestId, route),
    update: (accessToken, route) => updatePocketRequestRoute(accessToken, requestId, { phase: route.phase, txHash: route.txHash }),
  }) : undefined, [requestId])
  const sameChainOnly = asset !== 'USDC' || network === 'arc' || network === 'ethereum' || network === 'polygon'
  const requestLiquidity = usePocketPaymentLiquidityController({
    owner: email,
    funding: requestId ? {kind:'request',id:requestId} : undefined,
    enabled: !sameChainOnly && Boolean(paymentRequest?.status === 'accepted' && resolved && !requestConfirmed && !paymentTxHash),
    amount: paymentRequest?.amount ?? '',
    destination: sameChainOnly ? 'base' : network,
    getAccessToken,
    ensureWallet: walletController.ensureWallet,
    getEvmSession: walletController.getEvmSession,
    getSolanaSession: walletController.getSolanaSession,
    refreshBalances: wallets.refreshBalances,
    persistence: routePersistence,
  })
  const setNetwork = (next: SendNetwork) => { window.localStorage.setItem('pocket.home.network', next); setNetworkState(next); setResolved(null); setResolveError('') }

  useEffect(() => {
    if (!requestId || !authenticated) { setRequestLoading(false); return }
    let cancelled = false
    ;(async () => {
      setRequestLoading(true); setRequestError('')
      try {
        const token = await getAccessToken()
        if (!token) throw new Error('Sign in again to open this request.')
        const item = (await readPocketRequests(token)).find(candidate => candidate.id === requestId && candidate.direction === 'incoming')
        if (!item) throw new Error('This payment request is no longer available.')
        if (item.status === 'declined') throw new Error('You declined this request.')
        if (item.status === 'pending') throw new Error('Accept this request from Notifications before paying.')
        if (item.status === 'paid') { setPaymentRequest(item); setRequestConfirmed(true); setRequestAccepted(true); return }
        const prepared=await preparePocketRequestPayment(token,item.id)
        if(cancelled)return
        setPaymentRequest(prepared)
        setAsset(prepared.asset==='USDT'?'USDT':'USDC')
        setNetwork(item.network === 'multi' || item.network==='xlayer' ? 'base' : item.network)
        setPocketId(item.senderPocketId)
      } catch (reason) { if (!cancelled) setRequestError(reason instanceof Error ? reason.message : 'This payment request could not load.') }
      finally { if (!cancelled) setRequestLoading(false) }
    })()
    return () => { cancelled = true }
  }, [authenticated, getAccessToken, requestId]) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if(!requestId || !paymentRequest?.recipientAddress)return
    const address=paymentRequest.recipientAddress
    setResolved({pocketId:paymentRequest.senderPocketId,name:paymentRequest.senderName,network,address});send.setAddress(address)
  }, [network,requestId,paymentRequest])

  useEffect(() => {
    if (!paymentRequest || paymentRequest.status !== 'accepted') return
    if (send.amount !== paymentRequest.amount) send.setAmount(paymentRequest.amount)
  }, [paymentRequest, send.amount]) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!requestId || !send.txHash || !['successful','submitted'].includes(send.status)) return
    setPaymentTxHash(send.txHash)
    window.localStorage.setItem(`pocket.request.payment.${requestId}`, send.txHash)
  }, [requestId, send.txHash, send.status])

  useEffect(() => {
    if (!paymentRequest || requestConfirmed || !paymentTxHash) return
    let cancelled = false
    ;(async () => {
      for (let attempt = 0; attempt < 10 && !cancelled; attempt += 1) {
        try {
          const token = await getAccessToken()
          if (!token) throw new Error('Sign in again to confirm this payment.')
          const completed = await completePocketRequest(token, paymentRequest.id, paymentTxHash)
          if (!cancelled) { setPaymentRequest(completed); setRequestConfirmed(true); setRequestAccepted(true); setRequestError(''); window.localStorage.removeItem(`pocket.request.payment.${paymentRequest.id}`); window.localStorage.removeItem(`pocket.request.accepted.${paymentRequest.id}`) }
          return
        } catch (reason) {
          if (attempt === 9 && !cancelled) setRequestError(reason instanceof Error ? reason.message : 'Payment was sent, but confirmation is still pending.')
          if (attempt < 9) await new Promise(resolve => window.setTimeout(resolve, 1800))
        }
      }
      if(!cancelled)setRequestCheckedHash(paymentTxHash)
    })()
    return () => { cancelled = true }
  }, [getAccessToken, paymentRequest, paymentTxHash, requestConfirmed])

  useEffect(() => {
    if (!paymentRequest || paymentRequest.status !== 'accepted' || !requestAccepted || requestConfirmed) return
    let cancelled = false
    const reconcile = async () => {
      try {
        const token = await getAccessToken()
        if (!token) return
        const next = await reconcilePocketRequest(token, paymentRequest.id)
        if (!cancelled && next.status === 'paid') {
          setPaymentRequest(next)
          setRequestConfirmed(true)
          setRequestError('')
          window.localStorage.removeItem(`pocket.request.payment.${paymentRequest.id}`)
          window.localStorage.removeItem(`pocket.request.accepted.${paymentRequest.id}`)
        }
      } catch {
        // A submitted transfer remains protected by its idempotency key. The
        // next bounded reconciliation pass checks the same on-chain payment.
      }
    }
    void reconcile()
    const interval = window.setInterval(reconcile, 5_000)
    return () => { cancelled = true; window.clearInterval(interval) }
  }, [getAccessToken, paymentRequest, requestAccepted, requestConfirmed])
  const submitPayment = useCallback(async () => {
    setResultDismissed(false); setAttemptedAt(Date.now())
    if (!paymentRequest) {
      await send.withdraw({ preserveForm: true })
      return
    }
    try {
      const destinationWallet = sameChainOnly ? undefined : await requestLiquidity.ensureLiquidity()
      const accepted = await send.withdraw(sameChainOnly ? { preserveForm: true } : { balanceOverride: Number(paymentRequest.amount), walletOverride: destinationWallet, preserveForm: true })
      if (accepted) {
        setRequestAccepted(true)
        window.localStorage.setItem(`pocket.request.accepted.${paymentRequest.id}`, 'true')
      }
    } catch {
      // The liquidity controller owns the durable progress and user-facing
      // error. A confirmed bridge is resumed rather than submitted twice.
    }
  }, [paymentRequest, requestLiquidity.ensureLiquidity, send.withdraw, sameChainOnly])

  const requestPaid = requestConfirmed
  const fundingAsset = send.status==='idle'&&!paymentTxHash&&!requestAccepted ? (fundingShortfall(send.error || requestLiquidity.error, asset) || (requestLiquidity.insufficient || (!paymentRequest && amountExceedsBalance(send.feePreview?.total || send.amount,shownBalance,balanceKnown&&!balanceStale)) ? asset : null)) : null
  const cancelFunding=()=>{setReviewOpen(false);setResultDismissed(true);send.reset();setAttemptedAt(0);setPocketId('');setResolved(null);setResolveError('');if(requestId)navigate(POCKET_BASE_PATH+POCKET_ROUTES.notifications)}
  const fundingProps={asset:fundingAsset,network,onReturn:async()=>{await send.recheckFunding();if(paymentRequest)await requestLiquidity.recheckFunding();setReviewOpen(false)},onCancel:cancelFunding,locked:reviewPreparing||approvalBusy||send.pending}
  const transactionState = paymentRequest && requestConfirmed ? 'successful' : send.error && send.status==='idle' ? 'failed' : send.status === 'successful' && !paymentRequest ? 'successful' : send.status === 'pending' || send.status === 'submitted' || requestAccepted || Boolean(paymentTxHash) ? 'pending' : 'failed'
  const requestChecking = Boolean(paymentRequest && !requestConfirmed && (paymentTxHash || send.txHash) && requestCheckedHash !== (paymentTxHash || send.txHash) && !(send.status === 'idle' && send.error))
  const resultOpen = !send.blockedReference && !resultDismissed && !requestChecking && (send.status === 'submitted' || send.status === 'successful' || requestConfirmed || requestAccepted || Boolean(paymentTxHash) || Boolean(attemptedAt && send.error && !fundingAsset))
  const resultReceipt = (send.reference || paymentRequest?.transactionHash) ? pocketActivityReceipt({paymentFunding: requestLiquidity.paymentFunding,eventId: requestId || send.reference, txHash: paymentRequest?.transactionHash || send.txHash, chain: network, payer: wallets.wallets[network]?.address || '', recipient: send.address || resolved?.address || '', assetSymbol: asset, memo: paymentRequest ? 'Request payment' : `${asset} sent`, amount: paymentRequest?.amount || send.amount, ts: attemptedAt || paymentRequest?.updatedAt || Date.now(), source: paymentRequest ? 'request' : 'wallet-withdrawal', settlementType: 'wallet_transfer', direction: 'out', paycrestStatus: transactionState === 'successful' ? (paymentRequest ? 'paid' : 'confirmed') : transactionState === 'failed' ? 'failed' : 'submitted'}, { allowPending: true }) : null
  const digital=useDigitalRecipient({owner:email,network,asset,address:send.address,change:send.setAddress,getAccessToken,initialId:preparedMode==='pocket'?preparedRecipient:'',disabled:!!requestId||send.pending||reviewOpen||resultOpen})
  if (authenticated && requestLoading && !paymentRequest) return <PocketLoadingState active="home" />
  const amountReady = /^\d+(?:\.\d{1,6})?$/.test(send.amount.trim()) && Number(send.amount) > 0
  const recipientReady = mode === 'pocket' ? Boolean(resolved && resolved.pocketId === pocketId && resolved.network === network) : digital.ready
  return <PocketRouteShell active="home" fixedPage refreshEnabled={false} onSelect={tab => navigate(POCKET_BASE_PATH + navPath(tab))}>
    <PocketFlowHeader centered title={paymentRequest ? 'Pay request' : 'Send'} onBack={() => navigate(requestId ? POCKET_BASE_PATH + POCKET_ROUTES.notifications : POCKET_BASE_PATH + POCKET_ROUTES.transfer)} />
    {requestError && !paymentRequest ? <section className="rounded-[26px] border border-gray-100 bg-white p-6 text-center shadow-sm dark:border-[#262626] dark:bg-[#0D0D0D] dark:shadow-none"><p className="text-sm font-semibold">Request unavailable</p><p className="mt-2 text-xs leading-5 text-gray-500 dark:text-gray-400">{requestError}</p><button type="button" onClick={() => navigate(POCKET_BASE_PATH + POCKET_ROUTES.notifications)} className="pocket-cta-primary mt-5 px-6">Back to notifications</button></section> :
    <section className="pocket-send-form flex min-h-0 flex-1 flex-col">
      <div className="pocket-form-fields min-h-0 flex-1 space-y-4 overflow-y-auto overscroll-contain">
      {paymentRequest && <div><p className="text-xs font-medium text-gray-500 dark:text-gray-400">Request from {paymentRequest.senderName}</p><p className="mt-1 text-sm font-semibold">{paymentRequest.title}</p><p className="mt-1 text-[10px] font-medium text-gray-500 dark:text-gray-400">Sent {new Date(paymentRequest.createdAt).toLocaleDateString([], { day: 'numeric', month: 'short', year: 'numeric' })} at {new Date(paymentRequest.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</p></div>}
      <SendAvailable symbol={asset}>{balanceKnown ? formatPocketDisplayAmount(shownBalance) : !wallets.resolved || wallets.balanceBusy ? <PocketAmountShimmer label="Loading available balance" /> : "Unavailable"}</SendAvailable>
      <PocketSendPicker network={network} asset={asset} disabled={!!requestId||reviewOpen||send.pending}/>
      {mode === 'pocket' ? <label className="block"><span className="text-sm font-medium text-gray-700 dark:text-gray-200">Recipient Pocket ID</span><span className="relative mt-2 block"><input type="text" inputMode="text" autoCapitalize="none" autoCorrect="off" value={pocketId} readOnly={Boolean(paymentRequest)} placeholder="Enter Pocket ID" className="w-full rounded-xl border border-gray-200 bg-white px-3.5 py-3 pr-11 text-sm outline-none  read-only:bg-gray-50 dark:border-[#262626] dark:bg-[#121212] dark:read-only:bg-white/[0.025]" />{resolving ? <PocketRecipientLookup label="Looking up Pocket ID" /> : resolved ? <Check className="absolute right-4 top-1/2 h-4 w-4 -translate-y-1/2 text-gray-600 dark:text-gray-300" /> : null}</span></label> : digital.fields}
      {resolved && <PocketRecipientIdentity resolved={resolved}/>}
      <PocketSendAmount onActivate={sendKeypad.show} value={send.amount} onChange={send.setAmount} symbol={asset} disabled={!!paymentRequest}/>

      {paymentRequest && !requestLiquidity.insufficient && !requestLiquidity.error && requestLiquidity.notice && (requestLiquidity.route?.kind === 'bridge' || requestLiquidity.busy || requestLiquidity.insufficient) && <p className="rounded-xl bg-blue-50 px-3 py-2 text-center text-xs font-semibold leading-5 text-blue-700 dark:bg-blue-400/10 dark:text-blue-200">{requestLiquidity.notice}</p>}
      {send.notice && !reviewOpen && !resultOpen && <p className="text-center text-xs font-semibold text-emerald-600">{send.notice}</p>}
      </div>
      <div className="pocket-keypad-dock" style={{ visibility: reviewOpen || resultOpen ? 'hidden' : undefined }}>
      {!paymentRequest && sendKeypad.open && <PocketAmountKeypad presets={sendPresets(balanceKnown&&!balanceStale?balance:null,6,send.setAmount)} value={send.amount} onChange={send.setAmount} disabled={reviewPreparing || approvalBusy || send.pending || reviewOpen || resultOpen}/>}
      {!reviewOpen&&!resultOpen&&<SendError message={digital.error||resolveError||requestError||(!fundingAsset&&(send.error||wallets.error||requestLiquidity.error))||null} retry={digital.retry||(!digital.error&&!requestError&&!send.error&&wallets.error&&!wallets.balanceBusy?()=>void wallets.refreshBalances():undefined)}/>}
      <PocketFundingAction flow={paymentRequest?'payment':'transfer'} {...fundingProps}><button type="button" className="pocket-cta-primary w-full" disabled={!recipientReady || !amountReady || resolving || reviewOpen || resultOpen} onClick={async()=>{setResultDismissed(false);setAttemptedAt(0);setReviewOpen(true);setReviewPreparing(true);try{if(!paymentRequest)await send.prepare()}catch{/* Preparation errors stay inside the review. */}finally{setReviewPreparing(false)}}}>Continue</button></PocketFundingAction>
      </div>
    </section>}
    {reviewOpen && !resultOpen && <PocketBottomSheet title={paymentRequest ? 'Confirm payment' : 'Confirm send'} showCloseButton dismissOnBackdrop={false} dismissible={!reviewPreparing && !approvalBusy && send.status === 'idle'} onClose={()=>setReviewOpen(false)}>
      <PocketConfirmationDetails amount={formatPocketPaymentAmount(send.amount) + ' ' + asset} rows={[
        ...((resolved||digital.match) ? [['Recipient', (resolved||digital.match)!.name] as [string,string]] : []),
        ['Wallet address', <span className="break-all">{send.address || resolved?.address}</span>],
        ['Network', networkLabel(network)],
        ...(reviewPreparing ? [['Fee', <PocketAmountShimmer label="Updating fee" />], ['Total', <PocketAmountShimmer label="Updating total" />]] as Array<[string, React.ReactNode]> : send.feePreview ? [['Fee', formatPocketPaymentAmount(send.feePreview.network) + ' ' + asset], ['Total', formatPocketPaymentAmount(send.feePreview.total) + ' ' + asset]] as Array<[string,string]> : []),
      ]} />
      <div className="mt-5">{send.blockedReference?<div className="space-y-3"><p className="text-center text-sm">This transfer is already being checked. No new payment was started.</p><button type="button" className="pocket-cta-primary w-full" onClick={()=>navigate(POCKET_BASE_PATH+POCKET_ROUTES.activity)}>View activity</button></div>:<PocketFundingAction flow={paymentRequest?'payment':'transfer'} {...fundingProps}>{requestPaid ? <div className="rounded-2xl bg-emerald-50 px-4 py-4 text-center dark:bg-emerald-400/10"><Check className="mx-auto h-5 w-5 text-emerald-600" /><p className="mt-2 text-sm font-semibold">Request paid</p><p className="mt-1 text-[11px] leading-5 text-gray-500 dark:text-gray-400">{requestConfirmed ? 'The sender has been notified and this transfer will appear in Activity.' : 'Payment sent. View it in Activity.'}</p></div> : <PocketSlideAction plain loadingContent={reviewPreparing || Boolean(paymentRequest && requestLiquidity.checking)} onApprovalBusyChange={setApprovalBusy} status={reviewPreparing ? 'idle' : requestChecking ? 'submitted' : paymentRequest && (requestLiquidity.status === 'waiting' || requestLiquidity.status === 'reconciling') ? 'submitted' : paymentRequest && requestLiquidity.status === 'moving' ? 'pending' : send.status} disabled={!recipientReady || !amountReady || resolving || Boolean(paymentTxHash) || Boolean(paymentRequest && (requestLiquidity.checking || requestLiquidity.insufficient))} onConfirm={submitPayment} labels={{ disabled: paymentTxHash ? 'Confirming payment' : paymentRequest && requestLiquidity.checking ? 'Confirm payment' : paymentRequest && requestLiquidity.insufficient ? 'Insufficient '+asset : recipientReady ? 'Enter amount' : 'Choose recipient', idle: paymentRequest ? 'Confirm payment' : 'Confirm send', pending: requestLiquidity.status === 'moving' ? 'Moving USDC' : 'Sending', submitted: requestLiquidity.status === 'waiting' || requestLiquidity.status === 'reconciling' ? 'USDC moving' : requestChecking ? 'Confirming payment' : 'Transfer submitted', successful: paymentRequest ? 'Request paid' : 'Sent' }} />}</PocketFundingAction>}</div>
      {!fundingAsset && (send.error || requestLiquidity.error) && <p role="alert" className="mt-3 text-xs text-red-500">{send.error || requestLiquidity.error}</p>}
    </PocketBottomSheet>}
    {resultOpen && <PocketTransactionSheet title={paymentRequest ? 'Request payment' : 'Transfer'} state={transactionState} amount={formatPocketPaymentAmount(paymentRequest?.amount || send.amount) + ' ' + asset} receipt={resultReceipt} detail={transactionState === 'failed' ? send.error : transactionState === 'pending' ? 'Transfer submitted. Check Activity for updates.' : undefined} onDone={() => { setResultDismissed(true); setReviewOpen(false); send.reset(); if (transactionState === 'failed' && requestId) { setPaymentTxHash(''); setRequestAccepted(false); window.localStorage.removeItem(`pocket.request.payment.${requestId}`); window.localStorage.removeItem(`pocket.request.accepted.${requestId}`) } if (!requestId) { digital.clear(); setPocketId(''); setResolved(null); setResolveError(''); setAttemptedAt(0) } }} />}
  </PocketRouteShell>
}
