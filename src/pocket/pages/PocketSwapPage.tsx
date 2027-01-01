import { networkEnabled } from '../../lib/networkAvailability'
import {approvePocketSigningRetry} from '../lib/pocketPaymentApproval'
import usePocketBaseCngnHolding from '../hooks/usePocketBaseCngnHolding'
import usePocketCeloPortfolio from '../hooks/usePocketCeloPortfolio'
import {SwapHoldingContext,LegacyAssetContext,SwapEntryContext,SwapPickerContext,type SwapSide} from '../components/PocketSwapPicker'
import {crossBridgeAwaitsApproval,resumeCrossBridgeApproval} from '../lib/pocketCrossBridgeApproval'
import PocketExchangeLoading from '../components/PocketExchangeLoading'
import {pocketSwapNetworkInput} from '../lib/pocketSwapNetworkInput'
import {pocketBaseEurcEnabled} from '../lib/pocketEurcRelease'
import usePocketDisplayCurrency from '../hooks/usePocketDisplayCurrency'
import usePocketFxQuote from '../hooks/usePocketFxQuote'
import {PocketSelectorValuationContext,selectorFiatEstimate,selectorHoldingValue} from '../components/PocketSelectorValuation'
import usePocketPortfolio from '../hooks/usePocketPortfolio'
import {stockPickerTokens} from '../lib/pocketStockPickerTokens'
import usePocketBscBalances from '../hooks/usePocketBscBalances'
import {pocketNativeAsset} from '../lib/pocketNativeAssets'
import usePocketCrossBridgeCapabilities from '../hooks/usePocketCrossBridgeCapabilities'
import {formatUnits} from 'viem'
import PocketCrossBridgePanel,{crossBridgeRequest} from '../components/PocketCrossBridgePanel'
import {crossBridgeAssets,type CrossBridgeNetwork} from '../lib/pocketCrossBridgeAssets'
import {pocketBridgeRecoveryRoute} from '../lib/pocketBridgeOperation'
import usePocketEurcBalances from '../hooks/usePocketEurcBalances'
import {cancelPocketBridge} from '../lib/pocketCancelBridge'
import {signCircleSolanaTransaction,executeCircleNativeSolanaChallenge} from '../../lib/circleSolanaEmailWallet'
import PocketInboundBridgePanel from '../components/PocketInboundBridgePanel'
type ExchangeValue={total:number|null;loading:boolean}
import PocketBscBridgePanel,{bscBridgeRequest} from '../components/PocketBscBridgePanel'
import PocketBscSwapPanel from '../components/PocketBscSwapPanel'
﻿import {PocketBridgeTrackingContext,type PocketBridgeTracking} from '../components/PocketBridgeTrackingContext'
import {pocketNativeOnNetwork} from '../lib/pocketNativeAssets'
import PocketNativeSwapPanel,{type NativeEvmSwapNetwork} from '../components/PocketNativeSwapPanel'
import usePocketNativeBalances from '../hooks/usePocketNativeBalances'
import PocketStockTrade from '../components/PocketStockTrade'
import PocketOutboundBridgePanel from '../components/PocketOutboundBridgePanel'
import usePocketStockWallet from '../hooks/usePocketStockWallet'
import {sponsoredTransferRequest} from '../api/pocketSponsoredTransfer'
import PocketBridgeProgressSheet, {type ActivePocketBridge} from '../components/PocketBridgeProgressSheet'
import { pocketPricingMessage } from '../lib/pocketPricingMessage'
import PocketBridgeForm from '../components/PocketBridgeForm'
import PocketFundingAction from '../components/PocketFundingAction'
import {fundingShortfall,amountExceedsBalance} from '../lib/pocketFundingShortfall'
import usePocketBridgeActivity from '../hooks/usePocketBridgeActivity'
import { useCallback, useEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { POCKET_NATIVE_BACK_EVENT } from '../lib/pocketNativeBack'
import PocketArcSwapPanel from '../components/PocketArcSwapPanel'
import PocketFlowHeader from '../components/PocketFlowHeader'
import PocketRouteShell from '../components/PocketRouteShell'

import PocketUsdtBridgePanel from '../components/PocketUsdtBridgePanel'
import PocketXLayerBridgePanel,{xlayerBridgeRequest} from '../components/PocketXLayerBridgePanel'
import {trackPocketOperation,readPocketOperations,beginPocketOperation,endPocketOperation} from '../lib/pocketOperationRecovery'
import {readPocketBridgeTransfers} from '../lib/pocketPendingBridge'
import {retrySavedExchange} from '../lib/pocketRetrySavedExchange'
import {executeCircleEvmEmailChallenge} from '../../lib/circleEvmEmailWallet'
import {pocketApiUrl} from '../lib/pocketRoutes'
import PocketSlideAction from '../components/PocketSlideAction'
import type { PocketNavTab } from '../components/PocketBottomNav'
import usePocketIdentity from '../hooks/usePocketIdentity'
import usePocketWallets from '../hooks/usePocketWallets'
import usePocketActivity from '../hooks/usePocketActivity'
import usePocketWalletController from '../controllers/usePocketWalletController'
import usePocketBridgeController from '../controllers/usePocketBridgeController'
import type { PocketBridgeNetwork } from '../api/pocketBridgeClient'

import { POCKET_BASE_PATH, POCKET_ROUTES, pocketPathFor } from '../lib/pocketRoutes'

const exchangeNetworks=[{value:'arc',label:'Arc'},{value:'xlayer',label:'X Layer'},{value:'bsc',label:'BNB Chain'},{value:'ethereum',label:'Ethereum'},{value:'base',label:'Base'},{value:'arbitrum',label:'Arbitrum'},{value:'polygon',label:'Polygon'},{value:'solana',label:'Solana'},{value:'celo',label:'Celo'}].filter(item=>networkEnabled(item.value))
function navPath(tab: PocketNavTab) {
  if (tab === 'profile') return POCKET_ROUTES.profile
  if (tab === 'bills') return pocketPathFor({ section: 'bills', view: 'overview' })
  if (tab === 'activity') return POCKET_ROUTES.activity
  return POCKET_ROUTES.home
}
import { POCKET_BRIDGE_NETWORKS, pocketBridgeNetworkLabel as label, savedPocketBridgeNetwork } from '../lib/pocketBridgeNetworks'

import PocketCashEntrySheet from '../components/PocketCashEntrySheet'
type CheckoutFunding = {stocks?:boolean;network:CrossBridgeNetwork;asset:string;onClose():void}
function ExchangeShell({funding,...props}:React.ComponentProps<typeof PocketRouteShell>&{funding?:CheckoutFunding}) { if(funding?.stocks)return <PocketCashEntrySheet stocks swipeEntry dismissible={!props.navigationDisabled} onClose={funding.onClose}>{props.children}</PocketCashEntrySheet>; return funding?<div className="flex min-h-0 flex-1 flex-col">{props.children}</div>:<PocketRouteShell {...props}/> }

export default function PocketSwapPage({funding}:{funding?:CheckoutFunding}={}) {
  const navigate = useNavigate()
  const [arcBridge,setArcBridge]=useState(false),[crossVersion,setCrossVersion]=useState(0)
  const [bridgeTracking,setBridgeTracking]=useState<PocketBridgeTracking|null>(null)
  const [activeBridge,setActiveBridge] = useState<ActivePocketBridge|null>(null)
  const [bridgeDismissed,setBridgeDismissed]=useState(false),[bridgeRetryError,setBridgeRetryError]=useState('')
  const bridgeRetryLocked=useRef(false)
  const restoredBridgeId=useRef('')
  const startedBridgeId=useRef('')
  const showStartedBridge=useCallback((bridge:ActivePocketBridge)=>{
    const key=bridge.owner+':'+bridge.id
    if(startedBridgeId.current!==key){startedBridgeId.current=key;setBridgeTracking(null)}
    restoredBridgeId.current='';setBridgeDismissed(false);setActiveBridge(bridge)
  },[])
  const [bridgeApprovalBusy, setBridgeApprovalBusy] = useState(false)
  const [swapBusy, setSwapBusy] = useState(false)
  const [swapNetwork,setSwapNetwork]=useState('arc')
  const visibleSwapAssets=useRef({from:'USDC',to:'USDC'})
  const [chosenPair,setChosenPair]=useState<{source:CrossBridgeNetwork;destination:CrossBridgeNetwork;from:string;to:string}>()
  const [swapInput,setSwapInput]=useState<{network:string;asset:string;output?:string}>({network:'',asset:''})
  const onSwapInputAsset=useCallback((asset:string)=>setSwapInput(current=>current.network===swapNetwork&&current.asset===asset?current:{network:swapNetwork,asset}),[swapNetwork])
  const swapInitialAsset=pocketSwapNetworkInput(swapNetwork,swapInput.asset,pocketBaseEurcEnabled)

  const [arcValue,setArcValue]=useState<ExchangeValue>({total:null,loading:true})
  const [mode, setMode] = useState<'bridge' | 'swap'>(funding?'bridge':'swap')
  const [bscBridgeEnabled,setBscBridgeEnabled]=useState(false),[bscBridgeSource,setBscBridgeSource]=useState<PocketBridgeNetwork|'bsc'|null>(null)
  const [bridgeAsset, setBridgeAsset] = useState<'USDC'|'USDT'>('USDC')
  const [usdtXlayerEnabled,setUsdtXlayerEnabled]=useState(false)
  const [usdtReturn,setUsdtReturn]=useState<{source?:'base'|'arbitrum'|'ethereum'|'polygon'|'solana';destination?:'base'|'arbitrum'|'ethereum'|'polygon'|'solana'}>({})
  const [bscXLayerDestination,setBscXLayerDestination]=useState(false)
  const [externalOutboundDestination,setExternalOutboundDestination]=useState<PocketBridgeNetwork>('base')
  useEffect(()=>{if(bridgeAsset==='USDT'&&externalOutboundDestination==='arc')setExternalOutboundDestination('base')},[bridgeAsset,externalOutboundDestination])
  const [outboundEnabled,setOutboundEnabled]=useState(false),[outboundSelected,setOutboundSelected]=useState(false)
  const stockWallet=usePocketStockWallet()
  const bscHoldings=usePocketBscBalances()
  const portfolio=usePocketPortfolio()
  const [xlayerEnabled,setXlayerEnabled]=useState(false),[xlayerSelected,setXlayerSelected]=useState(false)
  const { authenticated, email, getAccessToken } = usePocketIdentity()
  const celo=usePocketCeloPortfolio(authenticated?email:'',stockWallet.address||'')
  const cross=usePocketCrossBridgeCapabilities(authenticated,email,getAccessToken)
  const crossActive=cross.ready&&cross.enabled&&!arcBridge
  const selectedRouteUnavailable=mode==='bridge'&&!funding&&cross.ready&&!cross.enabled&&!!chosenPair&&(
    chosenPair.from!=='USDC'||chosenPair.to!=='USDC'||chosenPair.source==='celo'||chosenPair.destination==='celo'||
    ([chosenPair.source,chosenPair.destination].includes('bsc')&&!bscBridgeEnabled)||
    (chosenPair.source==='xlayer'&&!outboundEnabled)||(chosenPair.destination==='xlayer'&&!xlayerEnabled)
  )
  const legacyBridgeActive=!funding&&cross.ready&&!selectedRouteUnavailable&&(!cross.enabled||arcBridge)
  useEffect(()=>{let disposed=false,timer:ReturnType<typeof setTimeout>|undefined;setBscBridgeEnabled(false);setBscBridgeSource(null);const load=()=>{if(authenticated&&email)void Promise.all([bscBridgeRequest(getAccessToken,'base'),bscBridgeRequest(getAccessToken,'bsc')]).then(results=>{if(disposed)return;setBscBridgeEnabled(results.every(r=>r.enabled===true));for(const result of results)for(const saved of result.pending||[])trackPocketOperation(email,'bridge',saved)}).catch(()=>{if(!disposed)timer=setTimeout(load,5000)})};load();return()=>{disposed=true;clearTimeout(timer)}},[authenticated,email,getAccessToken])
  const retryOwner=useRef(email);retryOwner.current=email
  useEffect(()=>{
    let disposed=false,timer:ReturnType<typeof setTimeout>|undefined;setXlayerEnabled(false);setUsdtXlayerEnabled(false);setXlayerSelected(false);setUsdtReturn({})
    const load=()=>{if(authenticated&&email)void xlayerBridgeRequest(getAccessToken).then(data=>{if(disposed)return;setXlayerEnabled(data.enabled===true);setUsdtXlayerEnabled(data.usdtEnabled===true);for(const pending of data.pending||[])trackPocketOperation(email,'bridge',pending)}).catch(()=>{if(!disposed)timer=setTimeout(load,5000)})};load()
    return()=>{disposed=true;clearTimeout(timer)}
  },[authenticated,email,getAccessToken])
  useEffect(()=>{
    let disposed=false,timer:ReturnType<typeof setTimeout>|undefined;setOutboundEnabled(false);setOutboundSelected(false)
    const load=()=>{if(authenticated&&email&&stockWallet.address)void sponsoredTransferRequest({action:'bridge-capabilities',wallet:stockWallet.address},getAccessToken).then((data:any)=>{if(disposed)return;setOutboundEnabled(data.enabled===true);for(const pending of data.pending||[])trackPocketOperation(email,'bridge',pending)}).catch(()=>{if(!disposed)timer=setTimeout(load,5000)})};load()
    return()=>{disposed=true;clearTimeout(timer)}
  },[authenticated,email,stockWallet.address,getAccessToken])
  useEffect(()=>{setActiveBridge(null);setBridgeTracking(null)},[email])
  const wallets = usePocketWallets({ authenticated, email, getAccessToken })
  const baseCngn=usePocketBaseCngnHolding(wallets.wallets.base?.address)
  const eurcBalances=usePocketEurcBalances({owner:email,getAccessToken,wallets:wallets.wallets,enabled:mode==='swap'||mode==='bridge'&&crossActive})
  const nativeBalances=usePocketNativeBalances({owner:email,getAccessToken,wallets:wallets.wallets,enabled:mode==='swap'||mode==='bridge'&&crossActive})
  const nativeSwapNetwork=['ethereum','base','arbitrum','polygon','solana'].includes(swapNetwork)?swapNetwork as NativeEvmSwapNetwork|'solana':null
  const nativeSwapRow=nativeBalances.rows.find(row=>row.network===nativeSwapNetwork)
  const stableSwapRow=wallets.displayRows.find(row=>row.key===nativeSwapNetwork)
  const activity = usePocketActivity({ authenticated, email, enabled: false, getAccessToken })
  const [source, setSource] = useState<PocketBridgeNetwork>(() => {
    if(funding)return funding.network==='base'?(networkEnabled('arbitrum')?'arbitrum':'solana'):'base'
    const saved = window.localStorage.getItem('pocket.home.network')
    return savedPocketBridgeNetwork(saved)
  })
  const onWalletReady = useCallback((network: PocketBridgeNetwork, wallet: { address: string; walletId?: string; blockchain?: string; updatedAt?: number }) => wallets.setWallets(current => ({ ...current, [network]: wallet })), [wallets.setWallets])
  const walletController = usePocketWalletController({ authenticated, email, getAccessToken, onWalletReady })
  const sourceBalance = wallets.rows.find(row => row.key === source)?.balance ?? 0
  const sourceBalanceKnown = Boolean(wallets.displayRows?.find(r=>r.key===source)?.known&&!wallets.displayRows?.find(r=>r.key===source)?.stale)
  const swap = usePocketBridgeController({ fixedDestination:funding&&!['xlayer','bsc'].includes(funding.network)?funding.network as PocketBridgeNetwork:undefined, enabled:mode==='bridge'&&legacyBridgeActive&&bridgeAsset==='USDC'&&!xlayerSelected&&!outboundSelected&&!bscBridgeSource, owner: email, source, sourceBalance, sourceBalanceKnown, wallets: wallets.wallets, ensureWallet: walletController.ensureWallet, getEvmSession: (network, address) => walletController.getEvmSession(network, address), getSolanaSession: walletController.getSolanaSession, getAccessToken, refresh: wallets.refreshBalances, onActivity: () => void activity.refresh(), onTracked:id=>showStartedBridge({owner:email,asset:'USDC',id}) })
  useEffect(()=>{if(arcBridge&&source!=='arc'&&swap.destination!=='arc')setArcBridge(false)},[arcBridge,source,swap.destination])
  const crossSaved=activeBridge?.rail==='cross'?readPocketOperations(email).find(r=>r.kind==='bridge'&&r.pending.quote.id===activeBridge.id)?.pending.quote:undefined
  const crossBalance=(network:CrossBridgeNetwork,asset:string,lastKnown=false):number|string|undefined=>{
    if(network==='base'&&asset==='cNGN')return baseCngn.quantity??undefined
    if(network==='celo'){const row=celo.holdings.find(r=>r.symbol===asset);return row?.known&&(lastKnown||!row.stale)?row.quantity:undefined}
    if(network==='bsc'){const row=bscHoldings.holdings.find(r=>r.symbol===asset);return row?.known&&(!row.stale||lastKnown)?row.quantity:undefined}
    if(network==='xlayer'){const snapshot=lastKnown?stockWallet.displaySnapshot:stockWallet.snapshot;if(!snapshot||!lastKnown&&(stockWallet.balanceStale||stockWallet.balanceError))return;return stockPickerTokens(snapshot,{includeUsdt:true,includeUsde:true,includeUsdg:true}).find(t=>t.symbol===asset)?.balance??undefined}
    if(pocketNativeAsset(asset)){const row=nativeBalances.rows.find(r=>r.network===network&&r.symbol===asset);return row&&(row.status==='ok'||lastKnown)?row.quantity??undefined:undefined}
    if(asset==='EURC'){const row=eurcBalances.rows.find(r=>r.network===network);return row&&(row.status==='ok'||lastKnown)?row.quantity??undefined:undefined}
    if(asset!=='USDC'&&asset!=='USDT'||asset==='USDT'&&network==='arc')return
    const row=wallets.displayRows.find(r=>r.key===network);return asset==='USDT'?row&&(!row.usdtStale||lastKnown)?row.usdt:undefined:row?.known&&(!row.stale||lastKnown)?row.balance:undefined
  }
  const preferredCurrency=usePocketDisplayCurrency()
  const reviewFx=usePocketFxQuote(1,preferredCurrency!=='USDC',preferredCurrency==='UGX'?'UGX':'NGN',true)
  const ngnFx=usePocketFxQuote(1,mode==='bridge'&&preferredCurrency!=='NGN','NGN',true)
  const cngnRate=(preferredCurrency==='NGN'?reviewFx:ngnFx).quote
  const selectorUsd=(network:string,asset:string,quantity:number|string|null,valueUsd?:number|string|null)=>{
    if(quantity==null||!Number.isFinite(Number(quantity))||Number(quantity)<0)return
    const amount=Number(quantity)
    let usd:number|null|undefined
    const quotedValue=valueUsd==null?undefined:Number(valueUsd)
    if(quotedValue!==undefined&&Number.isFinite(quotedValue)&&quotedValue>=0)usd=quotedValue
    else if(amount===0||asset==='USDC'||asset==='USDT')usd=amount
    else if(asset==='cNGN'&&cngnRate&&!cngnRate.stale&&cngnRate.rate>0&&cngnRate.expiresAt+30000>Date.now())usd=amount/cngnRate.rate
    else if(network==='celo'){
      const row=celo.holdings.find(r=>r.symbol===asset)
      if(row?.known&&row.quantity>0&&row.valueUsd!=null)usd=amount*row.valueUsd/row.quantity
    }else if(network==='xlayer'){
      const row=portfolio.holdings.find(r=>r.symbol===asset&&r.network==='X Layer')
      if(row?.known&&!row.stale&&row.valueUsd!=null)usd=row.quantity>0?amount*row.valueUsd/row.quantity:amount===0?0:undefined
    }else if(network==='bsc'){
      const row=bscHoldings.holdings.find(r=>r.symbol===asset)
      if(row?.known&&!row.stale&&row.valueUsd!=null)usd=row.quantity>0?amount*row.valueUsd/row.quantity:amount===0?0:undefined
    }else{
      usd=selectorHoldingValue(asset==='EURC'?eurcBalances.rows:nativeBalances.rows,network,asset,amount)
    }
    return usd
  }
  const selectorValue=(network:string,asset:string,quantity:number|string|null,valueUsd?:number|string|null)=>{
    return selectorFiatEstimate(selectorUsd(network,asset,quantity,valueUsd),preferredCurrency,reviewFx.quote?.currency===preferredCurrency?reviewFx.quote:undefined,Date.now(),30_000)
  }
  const inboundNetwork=bscBridgeSource||source,inboundRow=wallets.displayRows.find(r=>r.key===inboundNetwork)
  const inboundBalance=bridgeAsset==='USDC'?(inboundRow?.known&&!inboundRow.stale?wallets.rows.find(r=>r.key===inboundNetwork)?.balance:undefined):inboundRow&&!inboundRow.usdtStale?inboundRow.usdt:undefined
  const bridgeShortfall = fundingShortfall(swap.error)||(amountExceedsBalance(swap.quote?.total||swap.amount,sourceBalance,sourceBalanceKnown)?'USDC':null)
  const bridgeRecovery=usePocketBridgeActivity({owner:email,authenticated,rows:activity.rows,getAccessToken,getEvmSession:walletController.getEvmSession})
  useEffect(()=>{setBridgeDismissed(restoredBridgeId.current===activeBridge?.id);setBridgeRetryError('')},[activeBridge?.id])
  useEffect(()=>{if(bridgeDismissed&&bridgeTracking?.finished){setActiveBridge(null);setBridgeTracking(null);setCrossVersion(n=>n+1)}},[bridgeDismissed,bridgeTracking?.finished])
  async function cancelBridge(){
    if(!activeBridge||bridgeRetryLocked.current)return
    bridgeRetryLocked.current=true;setBridgeApprovalBusy(true)
    try{if(activeBridge.asset==='USDC'&&!activeBridge.rail){const saved=readPocketBridgeTransfers(email,localStorage).find(r=>r.id===activeBridge.id);if(saved)await bridgeRecovery.cancel(saved)}else{const saved=readPocketOperations(email).find(r=>r.kind==='bridge'&&r.pending.quote.id===activeBridge.id);if(saved)await cancelPocketBridge(email,saved.pending,getAccessToken)}}finally{bridgeRetryLocked.current=false;setBridgeApprovalBusy(false)}
  }
  async function retryBridge(){
    if(!activeBridge||bridgeRetryLocked.current)return
    bridgeRetryLocked.current=true;setBridgeApprovalBusy(true);setBridgeRetryError('')
    const current=activeBridge
    try{
      if(current.asset==='USDC'&&!current.rail){
        const saved=readPocketBridgeTransfers(email,localStorage).find(r=>r.id===current.id)
        if(saved){await bridgeRecovery.check(saved);const latest=readPocketBridgeTransfers(email,localStorage).find(r=>r.id===current.id);if(latest&&['completed','failed'].includes(latest.progress||''))setBridgeDismissed(false)}
        return
      }
      const record=readPocketOperations(email).find(r=>r.kind==='bridge'&&r.pending.quote.id===current.id)
      if(!record)return
      const value=record.pending,q=value.quote,route=pocketBridgeRecoveryRoute(q)
      if(q.rail==='cross'){
        beginPocketOperation(current.owner,q.id)
        const assertCurrent=()=>{if(retryOwner.current!==current.owner)throw Error('Wallet changed. Open the bridge again.')}
        const result=await resumeCrossBridgeApproval(value,{
          request:body=>crossBridgeRequest(getAccessToken,body),current:assertCurrent,
          session:()=>q.source==='solana'?walletController.getSolanaSession(q.walletAddress):walletController.getEvmSession(q.source,q.walletAddress),
          sign:async(session,challengeId)=>{await approvePocketSigningRetry();assertCurrent();return q.source==='solana'?executeCircleNativeSolanaChallenge({session,challengeId,amount:q.amount,totalAmount:q.total,recipient:q.destinationAddress,purpose:'bridge',asset:q.asset}):executeCircleEvmEmailChallenge({session,challengeId,approval:{asset:q.asset,amount:q.amount,totalAmount:q.total,purpose:'bridge'}})},
          save:next=>trackPocketOperation(current.owner,'bridge',next,'processing'),
        })
        const state=result.status==='completed'?'completed':result.status==='failed'?'failed':result.status==='refunded'?'refunded':result.status==='cancelled'?'cancelled':result.status==='not_submitted'?'not_submitted':crossBridgeAwaitsApproval(value,result)?'awaiting_approval':'processing'
        trackPocketOperation(email,'bridge',{...value,...result},state);return
      }
      if(current.asset!=='USDC'&&current.asset!=='USDT')throw Error('This saved bridge requires its matching approval adapter.')
      const approvalAsset=current.asset
      if(q.execution==='privy'||q.source==='solana'){
        // These rails recover through their journal; never recreate an uncertain signed transaction.
        let status:any
        if(q.rail==='bsc'&&q.source!=='solana'){status=await bscBridgeRequest(getAccessToken,'bsc',{action:'status',quoteToken:value.quoteToken})}
        else if(q.execution==='privy'){const data=await sponsoredTransferRequest({action:'status',wallet:q.walletAddress,attemptId:q.id},getAccessToken) as any;status={...data.bridge,txHash:data.hash}}
        else {
          const token=await getAccessToken();if(!token)throw Error('Sign in to continue this bridge.')
          beginPocketOperation(current.owner,q.id)
          const request=async(body:Record<string,unknown>)=>{const response=await fetch(pocketApiUrl(route.kind==='api'?route.path:(()=>{throw Error('Use the saved sponsored bridge status.')})()),{method:'POST',headers:{authorization:'Bearer '+token,'content-type':'application/json'},body:JSON.stringify({quoteToken:value.quoteToken,...body}),signal:AbortSignal.timeout(30000)});const data=await response.json();if(!response.ok||!data.ok)throw Error(data.error||'Could not check this bridge.');return data}
          status=await request({action:value.signedTransaction&&!value.txHash?'submit':'status',...(value.signedTransaction&&!value.txHash?{transaction:value.signedTransaction}:{})})
          if(!value.signedTransaction&&!value.txHash&&!value.approvalCompleted&&['not_submitted','awaiting_approval'].includes(status.status)&&status.reason!=='approval_expired'){
            const prepared=await request({action:'resume'}),session=await walletController.getSolanaSession(q.walletAddress)
            if(retryOwner.current!==current.owner)return
            await approvePocketSigningRetry()
            if(retryOwner.current!==current.owner)return
            const transaction=await signCircleSolanaTransaction({session,rawTransaction:prepared.transaction,memo:'Pocket '+current.asset+' bridge',bridge:{asset:approvalAsset,bridgeId:prepared.bridgeId,destination:q.destination,destinationAddress:q.destinationAddress,amount:q.amount,totalAmount:q.total,accessToken:token}})
            value.signedTransaction=transaction;value.approvalCompleted=true;trackPocketOperation(current.owner,'bridge',value)
            status=await request({action:'submit',transaction})
          }
        }
        if(retryOwner.current!==current.owner)return
        const state=status.status==='completed'?'completed':status.status==='failed'?'failed':status.status==='refunded'?'refunded':'processing'
        trackPocketOperation(email,'bridge',{...value,...(status.txHash?{txHash:status.txHash}:{}),...(status.destinationTxHash?{destinationTxHash:status.destinationTxHash}:{}),...(state==='refunded'?{refundAsset:status.refundAsset,refundAmount:status.refundAmount,refundNetwork:status.refundNetwork,refundTxHash:status.refundTxHash||status.destinationTxHash}:{})},state)
        if(state!=='processing')setBridgeDismissed(false)
        return
      }
      const session=await walletController.getEvmSession(q.source,value.walletAddress||q.walletAddress)
      beginPocketOperation(email,q.id)
      const request=async(body:Record<string,unknown>)=>{
        if(retryOwner.current!==current.owner)throw Error('Wallet changed. Open the bridge again.')
        const token=await getAccessToken();if(!token)throw Error('Sign in to retry this bridge.')
        const response=await fetch(pocketApiUrl(route.kind==='api'?route.path:(()=>{throw Error('Use the saved sponsored bridge status.')})()),{method:'POST',headers:{authorization:'Bearer '+token,'content-type':'application/json'},body:JSON.stringify({...body,circleUserToken:session.userToken}),signal:AbortSignal.timeout(30000)})
        const data=await response.json();if(!response.ok||!data.ok)throw Error(typeof data.error==='string'?data.error:'Could not check this bridge. Try again shortly.');return data
      }
      const result=await retrySavedExchange(value,request,async challengeId=>{await approvePocketSigningRetry();if(retryOwner.current!==current.owner)throw Error('Wallet changed. Open the bridge again.');return executeCircleEvmEmailChallenge({session,challengeId,timeoutMs:60000,approval:{asset:approvalAsset,amount:q.amount,totalAmount:q.total,purpose:'bridge'}})},approved=>trackPocketOperation(current.owner,'bridge',approved,'processing'))
      const s=result.status
      const state=s.status==='completed'?'completed':s.status==='failed'||s.status==='not_submitted'&&s.reason==='approval_expired'?'failed':s.status==='refunded'?'refunded':s.status==='awaiting_approval'?'awaiting_approval':'processing'
      trackPocketOperation(email,'bridge',{...result.pending,...(s.txHash?{txHash:s.txHash}:{}),...(s.destinationTxHash?{destinationTxHash:s.destinationTxHash}:{}),...(state==='refunded'?{refundAsset:s.refundAsset,refundAmount:s.refundAmount,refundNetwork:s.refundNetwork,refundTxHash:s.refundTxHash}:{})},state)
      if(['completed','failed','refunded'].includes(state))setBridgeDismissed(false)
    }catch(e){setBridgeRetryError((e as {retryDismissed?:boolean})?.retryDismissed?'':(e as Error).message)}finally{endPocketOperation(current.owner,current.id);bridgeRetryLocked.current=false;setBridgeApprovalBusy(false)}
  }
  const dismissBridge=()=>{setActiveBridge(null);setBridgeTracking(null);setBridgeDismissed(true);setCrossVersion(n=>n+1)}
  const setSourceNetwork = (value: PocketBridgeNetwork) => { if (bridgeApprovalBusy || swap.submitting || swap.status === 'confirming') return; window.localStorage.setItem('pocket.home.network', value); setSource(value) }
  const signing = swapBusy || bridgeApprovalBusy || swap.submitting || swap.status === 'confirming'
  useEffect(()=>{
    if(mode!=='bridge'||!legacyBridgeActive||activeBridge||signing||!email)return
    const restore=()=>{
      let found:ActivePocketBridge|undefined
      if(bridgeAsset==='USDC'&&!xlayerSelected&&!outboundSelected&&!bscBridgeSource){const r=readPocketBridgeTransfers(email,localStorage).find(r=>r.source===source&&!r.txHash&&!r.sourceConfirmed&&!['completed','failed'].includes(r.progress||''));if(r)found={owner:email,asset:'USDC',id:r.id}}
      else {const r=readPocketOperations(email).filter(r=>{try{pocketBridgeRecoveryRoute(r.pending.quote);return true}catch{return false}}).find(r=>r.kind==='bridge'&&!r.pending.txHash&&!r.pending.approvalCompleted&&r.pending.quote.rail!=='cross'&&!['completed','failed','refunded','cancelled','not_submitted'].includes(r.state)&&(r.pending.quote.asset||'USDT')===bridgeAsset&&(outboundSelected?r.pending.quote.execution==='privy':xlayerSelected?r.pending.quote.rail==='xlayer'&&r.pending.quote.execution!=='privy':r.pending.quote.rail!=='xlayer'));if(r)found={owner:email,asset:bridgeAsset,id:r.pending.quote.id,...(['xlayer','bsc'].includes(r.pending.quote.rail)?{rail:r.pending.quote.rail as 'xlayer'|'bsc'}:{})}}
      if(found){if(startedBridgeId.current===found.owner+':'+found.id)showStartedBridge(found);else{restoredBridgeId.current=found.id;setActiveBridge(found);setBridgeDismissed(true)}}
    }
    restore();window.addEventListener('pocket:operations-updated',restore);window.addEventListener('pocket:bridges-updated',restore)
    return()=>{window.removeEventListener('pocket:operations-updated',restore);window.removeEventListener('pocket:bridges-updated',restore)}
  },[mode,legacyBridgeActive,activeBridge,signing,email,bridgeAsset,source,xlayerSelected,outboundSelected,bscBridgeSource])
  useEffect(() => {
    if (!signing) return
    const blockBack = (event: Event) => event.preventDefault()
    window.addEventListener(POCKET_NATIVE_BACK_EVENT, blockBack)
    return () => window.removeEventListener(POCKET_NATIVE_BACK_EVENT, blockBack)
  }, [signing])

  useEffect(()=>{
    if(!funding||funding.stocks)return
    const back=(event:Event)=>{
      if(Array.from(document.querySelectorAll('[data-pocket-sheet]')).some(n=>Number((n.parentElement as HTMLElement)?.style.zIndex)>200))return
      event.preventDefault();event.stopImmediatePropagation();if(!signing)funding.onClose()
    }
    window.addEventListener(POCKET_NATIVE_BACK_EVENT,back,true)
    return()=>window.removeEventListener(POCKET_NATIVE_BACK_EVENT,back,true)
  },[funding,signing])
  const showCrossAssets=!cross.ready||cross.enabled
  const swapPicker = !funding&&mode==='swap'?{
    symbol:(side:SwapSide)=>visibleSwapAssets.current[side],
    observe:(side:SwapSide,symbol:string)=>{visibleSwapAssets.current[side]=symbol},
    network:()=>swapNetwork,
    choices:(which:SwapSide)=>exchangeNetworks.filter(n=>showCrossAssets||n.value!=='celo'&&(n.value!=='bsc'||bscBridgeEnabled)&&(n.value!=='xlayer'||(which==='from'?outboundEnabled:xlayerEnabled))).flatMap(n=>{
      const network=n.value as CrossBridgeNetwork
      return crossBridgeAssets(network).filter(t=>(showCrossAssets||t.symbol==='USDC')&&(network!=='base'||t.symbol!=='EURC'||pocketBaseEurcEnabled)).map(t=>({network,symbol:t.symbol,label:t.symbol,disabled:!showCrossAssets&&visibleSwapAssets.current[which==='from'?'to':'from']!=='USDC',holding:{network,asset:t.symbol,quantity:crossBalance(network,t.symbol,true)??null}}))
    }),
    change:(which:SwapSide,value:string,symbol:string)=>{
      const side=which==='from'?'source':'destination'
        if(value===swapNetwork||signing)return
        const other=swapNetwork as CrossBridgeNetwork
        const selected=value as CrossBridgeNetwork
        const source=side==='source'?selected:other
        const destination=side==='destination'?selected:other
        const from=side==='source'?symbol:visibleSwapAssets.current.from
        const to=side==='destination'?symbol:visibleSwapAssets.current.to
        if (!cross.enabled&&from==='USDC'&&to==='USDC'&&source!=='celo'&&destination!=='celo') {
          setBridgeAsset('USDC')
          setBscBridgeSource(source==='bsc'?'bsc':destination==='bsc'&&source!=='xlayer'?source as PocketBridgeNetwork:null)
          setBscXLayerDestination(destination==='xlayer')
          setOutboundSelected(source==='xlayer')
          setXlayerSelected(destination==='xlayer')
          if(source!=='bsc'&&source!=='xlayer')setSource(source as PocketBridgeNetwork)
          if(destination!=='bsc'&&destination!=='xlayer'){
            setExternalOutboundDestination(destination as PocketBridgeNetwork)
            swap.setDestination(destination as PocketBridgeNetwork)
          }
        }
        setChosenPair({source,destination,from,to})
        setArcBridge(false)
        setBridgeDismissed(true)
        setMode('bridge')
    }
  }:null
  const legacyAlternate=mode==='bridge'&&legacyBridgeActive&&!arcBridge&&!activeBridge&&!signing?{
    symbol:bridgeAsset==='USDC'?'USDT':'USDC',
    network:bridgeAsset==='USDC'?(bscBridgeSource||usdtReturn.source||'arbitrum'):(bscBridgeSource||source),
    select:()=>{swap.setAmount('');setXlayerSelected(false);setOutboundSelected(false);setBridgeAsset(bridgeAsset==='USDC'?'USDT':'USDC')}
  }:null
  return <LegacyAssetContext.Provider value={legacyAlternate}><SwapEntryContext.Provider value={!funding}><SwapPickerContext.Provider value={swapPicker}><PocketSelectorValuationContext.Provider value={selectorValue}><SwapHoldingContext.Provider value={(network,asset)=>{
    if(network==='base'&&asset==='cNGN')return {network,asset,...baseCngn}
    const quantity=crossBalance(network as CrossBridgeNetwork,asset,true)??null
    return {network,asset,quantity,valueUsd:selectorUsd(network,asset,quantity),unavailable:network==='celo'&&quantity===null&&(celo.unavailable||!stockWallet.address)}
  }}><ExchangeShell funding={funding} active="home" navigationDisabled={signing} refreshEnabled={false} fixedPage compactFlow scrollKey={mode} onSelect={tab => navigate(POCKET_BASE_PATH + navPath(tab))}>
    <PocketBridgeTrackingContext.Provider value={activeBridge&&activeBridge.owner===email&&(!crossActive||activeBridge.rail==='cross')?{...(bridgeTracking||{label:'Bridging',amount:'',source:'',destination:''}),dismiss:dismissBridge,cancel:cancelBridge,retry:()=>void retryBridge(),busy:bridgeApprovalBusy,error:bridgeRetryError}:null}><div key={crossVersion} data-pocket-cash-entry={funding?.stocks||undefined} data-pocket-swap-entry={funding ? undefined : true} className="flex min-h-0 flex-1 flex-col gap-3">
    {!funding?.stocks&&<PocketFlowHeader centered title={funding?'Bridge funds':'Convert'} onBack={() => { if (!signing) {if(funding)funding.onClose();else if(mode==='bridge'){setMode('swap');setArcBridge(false)}else navigate(POCKET_BASE_PATH + POCKET_ROUTES.home)} }} />}
    {mode==='bridge'&&(!cross.ready||selectedRouteUnavailable)&&<PocketExchangeLoading error={selectedRouteUnavailable?'This swap is temporarily unavailable.':cross.error} source={funding?source:crossSaved?.source||chosenPair?.source||source} destination={funding?.network||crossSaved?.destination||chosenPair?.destination||(source==='arbitrum'?'base':'arbitrum')} from={funding?'USDC':crossSaved?.asset||chosenPair?.from||'USDC'} to={funding?.asset||crossSaved?.destinationAsset||chosenPair?.to||'USDT'}/>}
    {funding&&cross.ready&&!cross.enabled&&<p className="py-6 text-center text-sm text-gray-500">{funding.stocks?'Stock funding is unavailable right now. Try again later.':'Bridge funding is currently unavailable. Return to use your deposit address.'}</p>}
    {mode==='bridge'&&crossActive&&<PocketCrossBridgePanel key={email+':cross:'+crossVersion} owner={email} fixedDestination={funding?{network:funding.network,asset:funding.asset}:undefined} onSameNetwork={funding?undefined:(network,asset,output)=>{if(signing||network==='celo')return;setSwapNetwork(network);setSwapInput({network,asset,output});setMode('swap')}} initial={crossSaved&&!funding?{source:crossSaved.source,destination:crossSaved.destination,from:crossSaved.asset,to:crossSaved.destinationAsset}:funding?{source:source,destination:funding.network,from:'USDC',to:funding.asset}:chosenPair??{source:source,destination:source==='arbitrum'?'base':'arbitrum',from:'USDC',to:'USDT'}} getAccessToken={getAccessToken} balance={crossBalance} displayBalance={(n,a)=>crossBalance(n,a,true)} balanceLoading={wallets.balanceBusy||nativeBalances.busy||eurcBalances.busy||stockWallet.balanceBusy} balanceFailed={!!(wallets.error||nativeBalances.unavailable||eurcBalances.unavailable||stockWallet.balanceError)} ensureWallet={async network=>(network==='bsc'||network==='xlayer'||network==='celo')?stockWallet.address?{address:stockWallet.address}:null:walletController.ensureWallet(network)} getSession={(network,address)=>walletController.getEvmSession(network as Exclude<PocketBridgeNetwork,'solana'>,address)} getSolanaSession={walletController.getSolanaSession} onBusyChange={setBridgeApprovalBusy} onRequote={id=>{setActiveBridge(current=>current?.id===id?null:current);setBridgeTracking(null);setBridgeRetryError('')}} onTracked={saved=>{const q=saved.quote;showStartedBridge({owner:email,id:q.id,asset:q.asset,destinationAsset:q.destinationAsset,selectionKey:q.selectionKey,rail:'cross'});setBridgeTracking({asset:q.asset,destinationAsset:q.destinationAsset,selectionKey:q.selectionKey,quote:q,label:'Bridging',amount:q.amount,source:q.source,destination:q.destination})}} onArc={(side,selection)=>{setArcBridge(true);setBridgeAsset('USDC');setXlayerSelected(false);setOutboundSelected(false);setBscBridgeSource(null);setSource(side==='source'?'arc':(['bsc','xlayer','celo'].includes(selection.source)?'base':selection.source) as PocketBridgeNetwork);swap.setDestination(side==='destination'?'arc':'base')}} refresh={async()=>{await Promise.all([wallets.refreshBalances(),nativeBalances.refresh(),eurcBalances.refresh(),stockWallet.refresh(),activity.refresh()])}}/>}

    {mode==='bridge'&&legacyBridgeActive&&bscBridgeSource==='bsc'&&<PocketBscBridgePanel key={email+bridgeAsset+bscBridgeSource+(bscXLayerDestination?'xlayer':externalOutboundDestination)} destination={bscXLayerDestination?'xlayer':externalOutboundDestination} onDestination={network=>{setBscXLayerDestination(network==='xlayer');if(network!=='xlayer')setExternalOutboundDestination(network)}} onReverse={()=>setBscBridgeSource(externalOutboundDestination)} owner={email} asset={bridgeAsset} source={bscBridgeSource} walletAddress={stockWallet.address||undefined} baseBalance={bridgeAsset==='USDC'?(wallets.rows.find(r=>r.key==='base')?.balance):wallets.displayRows.find(r=>r.key==='base')?.usdt} getAccessToken={getAccessToken} ensureBase={()=>bscXLayerDestination?Promise.resolve(stockWallet.address?{address:stockWallet.address}:null):walletController.ensureWallet(externalOutboundDestination)} getSession={address=>walletController.getEvmSession('base',address)} onRoute={setBscBridgeSource} onOther={(network,destination)=>{setBscBridgeSource(null);setXlayerSelected(false);setOutboundSelected(false);if(bridgeAsset==='USDT')setUsdtReturn(destination?{source:'base',destination:network as any}:{source:network as any,destination:network==='base'?'arbitrum':'base'});else{setSourceNetwork(destination?'base':network as PocketBridgeNetwork);if(destination)swap.setDestination(network as PocketBridgeNetwork)}}} onBusyChange={setBridgeApprovalBusy} onTracked={(id,asset)=>showStartedBridge({owner:email,id,asset,rail:'bsc'})} refresh={wallets.refreshBalances}/>}
    {mode==='bridge'&&legacyBridgeActive&&!bscBridgeSource&&outboundSelected&&<PocketOutboundBridgePanel key={email+bridgeAsset+externalOutboundDestination} initialDestination={externalOutboundDestination} owner={email} asset={bridgeAsset} onReverse={network=>{setOutboundSelected(false);setSourceNetwork(network);setXlayerSelected(true)}} wallet={stockWallet} getAccessToken={getAccessToken} ensureWallet={walletController.ensureWallet} refresh={wallets.refreshBalances} onBusyChange={setBridgeApprovalBusy} onTracked={(id,asset)=>showStartedBridge({owner:email,asset:asset||bridgeAsset,id,rail:'xlayer'})} onSource={network=>{if(network==='xlayer')return;setOutboundSelected(false);setSourceNetwork(network as PocketBridgeNetwork);if(bridgeAsset==='USDT')setUsdtReturn({source:network as any,destination:network==='base'?'arbitrum':'base'})}}/>}
    {mode==='bridge'&&legacyBridgeActive&&bridgeAsset==='USDT'&&!xlayerSelected&&!outboundSelected&&!bscBridgeSource&&<PocketUsdtBridgePanel bscEnabled={bscBridgeEnabled} onBsc={setBscBridgeSource} initialSource={usdtReturn.source} initialDestination={usdtReturn.destination} outboundEnabled={outboundEnabled} onOutbound={()=>{setXlayerSelected(false);setOutboundSelected(true)}} xlayerEnabled={usdtXlayerEnabled} onXLayer={network=>{setSourceNetwork(network);setXlayerSelected(true)}} onPrepared={saved=>showStartedBridge({owner:email,asset:'USDT',id:saved.quote.id})} onTracked={id=>showStartedBridge({owner:email,asset:'USDT',id})} ensureWallet={walletController.ensureWallet} key={email} owner={email} getAccessToken={getAccessToken} getSession={walletController.getEvmSession} getSolanaSession={walletController.getSolanaSession} balances={wallets.displayRows} refresh={wallets.refreshBalances} onActivity={()=>void activity.refresh()} onBusyChange={setBridgeApprovalBusy}/>}
    {mode==='bridge'&&legacyBridgeActive&&!outboundSelected&&(bscBridgeSource&&bscBridgeSource!=='bsc'||xlayerSelected&&!bscBridgeSource)&&<PocketInboundBridgePanel externalDestinations={[...(bscBridgeEnabled?['bsc' as const]:[]),...((bridgeAsset==='USDC'?xlayerEnabled:usdtXlayerEnabled)?['xlayer' as const]:[])]} onReverse={()=>{setBscXLayerDestination(false);setExternalOutboundDestination((bscBridgeSource||source) as PocketBridgeNetwork);if(bscBridgeSource)setBscBridgeSource('bsc');else{setXlayerSelected(false);setOutboundSelected(true)}}} key={email+bridgeAsset+(bscBridgeSource||source)+(bscBridgeSource?'bsc':'xlayer')} owner={email} source={(bscBridgeSource||source) as PocketBridgeNetwork} destination={bscBridgeSource?'bsc':'xlayer'} asset={bridgeAsset} balance={inboundBalance} getAccessToken={getAccessToken} ensureWallet={walletController.ensureWallet} getSession={walletController.getEvmSession} getSolanaSession={walletController.getSolanaSession} onBusyChange={setBridgeApprovalBusy} refresh={wallets.refreshBalances} onTracked={id=>showStartedBridge({owner:email,asset:bridgeAsset,id,rail:bscBridgeSource?'bsc':'xlayer'})} onSource={network=>{if(bscBridgeSource)setBscBridgeSource(network);else setSourceNetwork(network)}} onDestination={network=>{const from=(bscBridgeSource||source) as PocketBridgeNetwork;if(network==='bsc'){setXlayerSelected(false);setBscBridgeSource(from);return}if(network==='xlayer'){setBscBridgeSource(null);setSourceNetwork(from);setXlayerSelected(true);return}setBscBridgeSource(null);setXlayerSelected(false);setSourceNetwork(from);if(bridgeAsset==='USDT'&&from!=='arc')setUsdtReturn({source:from,destination:network as any});else swap.setDestination(network as PocketBridgeNetwork)}}/>}
    {mode==='swap'&&nativeSwapNetwork&&<PocketNativeSwapPanel initialOutputAsset={swapInput.network===swapNetwork?swapInput.output:undefined} displayBalances={{EURC:eurcBalances.rows.find(r=>r.network==='base')?.quantity??null,[pocketNativeOnNetwork(nativeSwapNetwork)!.symbol]:nativeSwapRow?.quantity??null,USDC:stableSwapRow?.known?stableSwapRow.balance:null,USDT:stableSwapRow?.usdt??null}} balanceLoading={wallets.balanceBusy||nativeBalances.busy||eurcBalances.busy} balanceFailed={!!(wallets.error||nativeBalances.unavailable||eurcBalances.unavailable)} initialInputAsset={swapInitialAsset} onInputAssetChange={onSwapInputAsset} key={email+':'+nativeSwapNetwork} owner={email} network={nativeSwapNetwork} balances={{EURC:eurcBalances.rows.find(r=>r.network==='base'&&r.status==='ok')?.quantity??null,[pocketNativeOnNetwork(nativeSwapNetwork)!.symbol]:nativeSwapRow?.status==='ok'?nativeSwapRow.quantity:null,USDC:stableSwapRow?.known&&!stableSwapRow.stale?stableSwapRow.balance:null,USDT:stableSwapRow&&!stableSwapRow.usdtStale?stableSwapRow.usdt??null:null}} getAccessToken={getAccessToken} getSession={async()=>{const wallet=await walletController.ensureWallet(nativeSwapNetwork);if(!wallet)throw Error('Reconnect your wallet to continue.');return nativeSwapNetwork==='solana'?walletController.getSolanaSession(wallet.address):walletController.getEvmSession(nativeSwapNetwork,wallet.address)}} onBusyChange={setSwapBusy} refresh={async()=>{await Promise.all([wallets.refreshBalances(),nativeBalances.refresh(),eurcBalances.refresh(),activity.refresh()])}}/>}
    {mode==='swap'&&swapNetwork==='bsc'&&<PocketBscSwapPanel initialOutputAsset={swapInput.network===swapNetwork?swapInput.output:undefined} initialInputAsset={swapInitialAsset} onInputAssetChange={onSwapInputAsset} owner={email} walletAddress={stockWallet.address} getAccessToken={getAccessToken} onBusyChange={setSwapBusy} refresh={activity.refresh}/>}
    {mode==='swap'&&swapNetwork==='xlayer'&&<PocketStockTrade initialOutputAsset={swapInput.network===swapNetwork?swapInput.output:undefined} initialInputAsset={swapInitialAsset} onInputAssetChange={onSwapInputAsset} key={email} wallet={stockWallet} initialMode="swap" nativeSwap onBusyChange={setSwapBusy} onDone={()=>navigate(POCKET_BASE_PATH + POCKET_ROUTES.home)}/>}
    {mode === "swap"&&swapNetwork==='arc'&&<PocketArcSwapPanel displayBalance={asset=>crossBalance('arc',asset,true)} initialInputAsset={swapInitialAsset} onInputAssetChange={onSwapInputAsset} onValueChange={setArcValue} key={email} enabled={mode === "swap"} onBusyChange={setSwapBusy} email={email} getAccessToken={getAccessToken} ensureWallet={() => walletController.ensureWallet("arc")} getSession={address => walletController.getEvmSession("arc", address)} refresh={wallets.refreshBalances} />}<PocketBridgeForm uniformAssetFields={arcBridge} destinationBalance={crossBalance(swap.destination,'USDC')} reviewSheet onReverse={()=>{if(signing||activeBridge)return;const previous=source;setSourceNetwork(swap.destination);swap.setDestination(previous)}} reviewBusy={signing||swap.submitting} cancelled={swap.cancelled} feedback={bridgeShortfall?undefined:swap.error} onRefresh={swap.refreshQuote} amountHint={bridgeShortfall?'Insufficient funds':undefined} maxLoading={swap.maxLoading} quoteLoading={swap.status === 'quoting'} asset="USDC" hidden={!legacyBridgeActive||mode!=="bridge"||bridgeAsset!=='USDC'||xlayerSelected||outboundSelected||!!bscBridgeSource} disabled={signing} source={source} destination={swap.destination} sources={[...(bscBridgeEnabled?[{value:'bsc',label:'BNB Chain'}]:[]),...POCKET_BRIDGE_NETWORKS.map(value=>({value,label:label(value)})),...(outboundEnabled?[{value:'xlayer',label:'X Layer'}]:[])]} destinations={[...(bscBridgeEnabled?[{value:'bsc',label:'BNB Chain'}]:[]),...swap.destinations.map(value=>({value,label:label(value)})),...(xlayerEnabled?[{value:'xlayer',label:'X Layer'}]:[])]} onSource={value=>{if(value==='bsc'){swap.setAmount('');setBscBridgeSource('bsc')}else if(value==='xlayer'){swap.setAmount('');setOutboundSelected(true)}else setSourceNetwork(value as PocketBridgeNetwork)}} onDestination={value=>{if(value==='bsc'){swap.setAmount('');setBscBridgeSource(source)}else if(value==='xlayer'){swap.setAmount('');setXlayerSelected(true)}else swap.setDestination(value as PocketBridgeNetwork)}} balance={sourceBalance} displayBalance={wallets.displayRows.find(r=>r.key===source&&r.known)?.balance} balanceUnavailable={!sourceBalanceKnown} balanceLoading={wallets.balanceBusy} balanceFailed={!!wallets.error} amount={swap.amount} onAmount={swap.setAmount} onMax={swap.setMax} maxDisabled={!sourceBalanceKnown} quote={swap.quote}>
      <PocketFundingAction showHint={false} flow="bridge" asset={bridgeShortfall} network={source} locked={signing||swap.submitting} onReturn={async()=>{await wallets.refreshBalances();await swap.refreshQuote()}} onCancel={()=>swap.setAmount('')}><PocketSlideAction loadingContent={swap.status === 'quoting'} approvalRequired={false} onApprovalBusyChange={setBridgeApprovalBusy} status={swap.status === 'confirming' ? 'pending' : 'idle'} disabled={signing || !swap.quote || Number(swap.quote.total) > sourceBalance || swap.status === 'quoting'} onConfirm={() => void swap.bridge()} labels={{ disabled: swap.status === 'quoting' ? 'Updating amount' : 'Enter bridge amount', idle: swap.quoteExpired?'Continue':'Confirm bridge', pending: 'Preparing bridge', submitted: 'Bridging...', successful: 'Bridged' }} /></PocketFundingAction>
    </PocketBridgeForm>
    {activeBridge&&activeBridge.owner===email&&<PocketBridgeProgressSheet key={activeBridge.id} active={activeBridge} dismissed={bridgeDismissed} onProgress={setBridgeTracking} onDone={funding?.stocks?funding.onClose:dismissBridge}/>}
    </div></PocketBridgeTrackingContext.Provider>
  </ExchangeShell></SwapHoldingContext.Provider></PocketSelectorValuationContext.Provider></SwapPickerContext.Provider></SwapEntryContext.Provider></LegacyAssetContext.Provider>
}
