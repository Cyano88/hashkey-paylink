import { networkEnabled } from '../../lib/networkAvailability'
import {confirmingCashTopUp} from '../lib/pocketCashTopUpStatus'
import {pocketBridgeMax,bridgeBalanceText} from '../lib/pocketBridgeMaxQuote'
import {cancelPocketBridge} from '../lib/pocketCancelBridge'
import { POCKET_BRIDGE_QUOTE_DEBOUNCE_MS } from '../lib/pocketBridgeQuoteTiming'
import {isPocketApprovalCancelled} from '../lib/pocketApprovalCancelled'
import {beginPocketOperation,endPocketOperation,trackPocketOperation,migratePocketOperations} from '../lib/pocketOperationRecovery'
import { pocketPricingMessage } from '../lib/pocketPricingMessage'
import {isPocketQuoteRejection} from '../lib/pocketQuoteRejection'
import {useCallback,useEffect,useRef,useState} from 'react'
import {executeCircleEvmEmailChallenge,type CircleEvmEmailSession} from '../../lib/circleEvmEmailWallet'
import {pocketApiUrl} from '../lib/pocketRoutes'
import {pocketBridgeNetworkLabel} from '../lib/pocketBridgeNetworks'
import PocketBridgeForm from './PocketBridgeForm'
import PocketSlideAction from './PocketSlideAction'
import PocketFundingAction from './PocketFundingAction'
import {signCircleSolanaTransaction} from '../../lib/circleSolanaEmailWallet'
import type {PocketSolanaEmailSession} from '../controllers/usePocketWalletController'


const NETWORKS=(['base','arbitrum','ethereum','polygon','solana'] as const).filter(networkEnabled)
type Network=typeof NETWORKS[number]
type Quote={total?:string;destinationAddress?:string;networkFeeUnits?:string;id:string;source:Network;destination:Network;walletAddress:string;amount:string;receive:string;minimumReceive:string;fee:string;expiresAt:number}
type Pending={approvalCompleted?:boolean;quote:Quote;quoteToken:string;signedTransaction?:string;challengeId?:string;txHash?:string;sourceConfirmed?:boolean;needsAttention?:boolean;awaitingApproval?:boolean;requiresWalletSession?:boolean}
export type PocketUsdtBridgeProps={bscEnabled?:boolean;onBsc?(source:Network|'bsc'):void;fixedDestination?:'base';onPrepared?(pending:Pending):void;outboundEnabled?:boolean;onOutbound?():void;initialSource?:Network;initialDestination?:Network;xlayerEnabled?:boolean;onXLayer?(source:Network):void;onTracked?(id:string):void;ensureWallet(network:Network):Promise<{address:string}|null>;owner:string;getAccessToken():Promise<string|null>;getSession(network:Exclude<Network,'solana'>,address:string):Promise<CircleEvmEmailSession>;getSolanaSession(address:string):Promise<PocketSolanaEmailSession>;onBusyChange(value:boolean):void;onActivity():void;refresh():Promise<unknown>;balances:Array<{key:string;usdt?:number;usdtStale?:boolean}>}
export default function PocketUsdtBridgePanel(props:PocketUsdtBridgeProps){
  const [cancelled,setCancelled]=useState(false)
  const [source,setSource]=useState<Network>((props.initialSource&&networkEnabled(props.initialSource)?props.initialSource:networkEnabled('arbitrum')?'arbitrum':'solana')),[destination,setDestination]=useState<Network>(props.fixedDestination||(props.initialDestination&&networkEnabled(props.initialDestination)?props.initialDestination:'base'))
  const [amount,setAmount]=useState(''),[quoted,setQuoted]=useState<(Pending&{sufficientBalance:boolean})|null>(null)
  const [pending,setPending]=useState<Pending|null>(null),[busy,setBusy]=useState(false),[loading,setLoading]=useState(true),[error,setError]=useState(''),[notice,setNotice]=useState('')
  const [recoveryFailed,setRecoveryFailed]=useState(false),[reload,setReload]=useState(0)
  const [preparing,setPreparing]=useState(false),[quoteExpired,setQuoteExpired]=useState(false)
  const [quoting,setQuoting]=useState(false)
  const [solanaEnabled,setSolanaEnabled]=useState(false),[solanaDestinationEnabled,setSolanaDestinationEnabled]=useState(false)
  const executionError=useRef('');const quotePaused=useRef(false);const maxRoute=useRef('');const maxRequested=useRef(false);const retainedMax=useRef('');const [maxRefresh,setMaxRefresh]=useState(0);const lock=useRef(false),version=useRef(0),session=useRef<CircleEvmEmailSession|null>(null),currentOwner=useRef(props.owner)
  currentOwner.current=props.owner
 if(maxRequested.current&&maxRoute.current!==(props.owner+'|'+source+'|'+destination))maxRequested.current=false
  const key='pocket:usdt-bridge:v1:'+encodeURIComponent(props.owner)
  const pendingRef=useRef<Pending|null>(null)
  pendingRef.current=pending
  const save=(value:Pending|null)=>{pendingRef.current=value;if(value)trackPocketOperation(props.owner,'bridge',value);else localStorage.removeItem(key);setPending(value)}
  const api=useCallback(async(body?:Record<string,unknown>,timeoutMs=30000)=>{
    const token=await props.getAccessToken();if(!token)throw Error('Sign in to bridge stablecoins.')
    const response=await fetch(pocketApiUrl('/api/pocket/usdt-bridge'),{method:body?'POST':'GET',headers:{authorization:'Bearer '+token,...(body?{'content-type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{}),signal:AbortSignal.timeout(body?timeoutMs:8000)})
    const data=await response.json().catch(()=>({ok:false,error:'Bridge service is unavailable.'}));if(response.status===404)throw Error('USDT bridging is updating. Try again shortly.');if(!response.ok||!data.ok)throw Object.assign(Error(data.error?.message||data.error||'Bridge request failed.'),{submissionRejected:body?.action==='execute'&&[400,401,403,409,422].includes(response.status),retryable:response.status>=500,status:response.status,code:data.code,maximumAmountUnits:data.maximumAmountUnits});return data
  },[props.getAccessToken])
  useEffect(()=>{let disposed=false;setLoading(true);setRecoveryFailed(false);setError('');setPending(null);session.current=null
    const owner=props.owner
    void (async()=>{
      try{migratePocketOperations(owner)
        for(let attempt=0;attempt<5;attempt++){
          try{const data=await api();if(disposed||currentOwner.current!==owner)return;setSolanaEnabled(data.solanaSourceEnabled===true);setSolanaDestinationEnabled(data.solanaDestinationEnabled===true);for(const remote of data.pending||[])trackPocketOperation(owner,'bridge',remote);setLoading(false);break}
          catch(e){if(disposed)return;const transient=(e as {retryable?:boolean}).retryable||e instanceof TypeError||(e as Error).name==='TimeoutError';if(!transient||attempt===4)throw e;await new Promise(resolve=>window.setTimeout(resolve,Math.min(8000,1000*2**attempt)));if(disposed)return}
        }
      }catch(e){if(!disposed){setError((e as Error).message);setRecoveryFailed(true);setLoading(false)}}
    })();return()=>{disposed=true;version.current++}
  },[props.owner,api,key,reload])
  useEffect(()=>{props.onBusyChange(busy||preparing);return()=>props.onBusyChange(false)},[busy,preparing,props.onBusyChange])
  useEffect(()=>{setQuoteExpired(false);if(!quoted)return;const timer=window.setTimeout(()=>setQuoteExpired(true),Math.max(0,quoted.quote.expiresAt-Date.now()));return()=>clearTimeout(timer)},[quoted])
  const invalidate=()=>{quotePaused.current=false;executionError.current='';maxRequested.current=false;retainedMax.current='';version.current++;setQuoted(null);setQuoting(false);setError('');setNotice('');session.current=null}
  const balance=props.balances.find(row=>row.key===source)
  const exceedsBalance=balance?.usdt!==undefined&&!balance.usdtStale&&Number(amount)>balance.usdt
  async function quote(manual=false){
    if(manual){quotePaused.current=false;executionError.current=''}
    if(quotePaused.current)return
    if(document.visibilityState!=='visible'||lock.current||busy||(!manual&&preparing)||pending||loading||recoveryFailed)return
    if(!/^\d+(\.\d{1,6})?$/.test(amount)||Number(amount)<=0)return
    const isMax=maxRequested.current,requestVersion=++version.current,deadline=Date.now()+30000;setQuoting(true);setError('')
    try{
      const wallet=await props.ensureWallet(source)
      if(requestVersion!==version.current)return
      if(!wallet)throw Error('Open your source wallet to continue.')
      await props.ensureWallet(destination)
      if(requestVersion!==version.current)return
      const active=source==='solana'?null:await props.getSession(source,wallet.address)
      if(requestVersion!==version.current)return
      session.current=active
      for(let attempt=0;attempt<3;attempt++){
        try{const request=(value:string)=>api({action:'quote',...(props.fixedDestination==='base'?{purpose:'cash'}:{}),source,destination,amount:value,circleUserToken:active?.userToken},Math.max(1,deadline-Date.now()));const data=isMax?await pocketBridgeMax(balance!.usdt!,6,request,()=>requestVersion===version.current):await request(amount);if(requestVersion===version.current){if(isMax&&data.quote.amount!==amount){retainedMax.current=props.owner+'|'+source+'|'+destination+'|'+data.quote.amount;setAmount(data.quote.amount)}setQuoted(data)}break}
        catch(e){if(requestVersion!==version.current)return;const transient=(e as {retryable?:boolean}).retryable||e instanceof TypeError||(e as Error).name==='TimeoutError';if(isMax||!transient||attempt===2||Date.now()+1000*2**attempt>=deadline)throw e;await new Promise(resolve=>window.setTimeout(resolve,1000*2**attempt));if(requestVersion!==version.current)return}
      }
    }catch(e){if(requestVersion===version.current){setError((e as Error).message)}}finally{if(requestVersion===version.current)setQuoting(false)}
  }
  const quoteRef=useRef(quote);quoteRef.current=quote
  useEffect(()=>{
    if(loading||recoveryFailed||pending)return
    if(retainedMax.current===props.owner+'|'+source+'|'+destination+'|'+amount){retainedMax.current='';return}
    const timer=window.setTimeout(()=>void quoteRef.current(),POCKET_BRIDGE_QUOTE_DEBOUNCE_MS)
    return()=>{clearTimeout(timer);version.current++}
  },[amount,source,destination,loading,recoveryFailed,props.owner,pending?.quote.id,maxRefresh])

  useEffect(()=>{
    const resume=()=>{
      if(document.visibilityState!=='visible'){if(quoting){version.current++;setQuoting(false)}return}
      if(pending||busy||preparing||loading||quoting)return
      if(recoveryFailed){setReload(value=>value+1);return}
      if(!quoted)void quoteRef.current()
    }
    document.addEventListener('visibilitychange',resume)
    window.addEventListener('online',resume)
    return()=>{document.removeEventListener('visibilitychange',resume);window.removeEventListener('online',resume)}
  },[quoted,quoting,pending,busy,preparing,loading,recoveryFailed])
  async function prepare(){
    if(quoted&&quoted.quote.expiresAt<=Date.now()){await quote(true);throw Error('Review refreshed quote')}
    setError('')
    try{
      if(!quoted||quoted.quote.expiresAt<=Date.now())throw Error('The amount needs updating. Continue to review it.')
      if(source==='solana')await props.getSolanaSession(quoted.quote.walletAddress)
      else session.current=await props.getSession(source,quoted.quote.walletAddress)
      if(quoted.quote.expiresAt<=Date.now())throw Error('The amount needs updating. Continue to review it.')
    }catch(e){session.current=null;setError((e as Error).message||'Could not prepare your wallet. Please try again.');throw e}
  }
  async function execute(){
    if(quoted?.quote.source==='solana'){await executeSolana(quoted);return}
    if(lock.current||!quoted||!session.current||!quoted.sufficientBalance)return
    if(quoted.quote.expiresAt<=Date.now()){setNotice('No bridge was sent. Review the refreshed amount and confirm again.');await quote(true);return}
    setCancelled(false);lock.current=true;setBusy(true);setError('');executionError.current='';let saved:Pending|null=null
    const owner=props.owner
    beginPocketOperation(owner,quoted.quote.id)
    try{
      props.onPrepared?.({quote:quoted.quote,quoteToken:quoted.quoteToken});saved={quote:quoted.quote,quoteToken:quoted.quoteToken};save(saved)
      const response=await api({action:'execute',quoteToken:saved.quoteToken,circleUserToken:session.current.userToken})
      if(currentOwner.current!==owner)return
      saved={...saved,challengeId:response.challengeId};save(saved)
      const result=await executeCircleEvmEmailChallenge({session:session.current,challengeId:response.challengeId,approval:{asset:'USDT',amount:saved.quote.amount,totalAmount:saved.quote.total,purpose:props.fixedDestination==='base'?'cash':'bridge'},pendingMessage:'Your bridge is saved. We will update it automatically.'})
      if(currentOwner.current!==owner)return
      saved={...saved,approvalCompleted:true,...(result.transactionHash?{txHash:result.transactionHash}:{})};save(saved)
      setNotice('');props.onActivity();void props.refresh()
    }catch(e){
      if(!props.fixedDestination&&saved&&isPocketApprovalCancelled(e)&&!saved.txHash){
        try{
          const state=await api({action:'status',quoteToken:saved.quoteToken,circleUserToken:session.current?.userToken})
          if(currentOwner.current===owner&&!state.txHash&&['awaiting_approval','not_submitted','cancelled'].includes(state.status)){
            trackPocketOperation(owner,'bridge',saved,'cancelled');endPocketOperation(owner,saved.quote.id)
            saved=null;save(null);setQuoted(null);setAmount('');setCancelled(true);setError('');return
          }
        }catch{/* Preserve uncertain submission for recovery. */}
      }
      if(saved&&!saved.challengeId&&(e as {submissionRejected?:boolean}).submissionRejected){
        trackPocketOperation(owner,'bridge',saved,'not_submitted')
        if(isPocketQuoteRejection(e)&&currentOwner.current===owner){
          endPocketOperation(owner,saved.quote.id);if(props.onPrepared)props.onTracked?.(saved.quote.id);saved=null;save(null);setQuoted(null)
          setNotice('No bridge was sent. Review the refreshed amount and confirm again.');executionError.current='';setError('');return
        }
      }
      executionError.current=(e as Error).message;setError(executionError.current)
    }finally{if(saved)endPocketOperation(owner,saved.quote.id);lock.current=false;setBusy(false)}
    if(saved&&currentOwner.current===owner){setPending(null);pendingRef.current=null;setQuoted(null);setAmount('');setError('');props.onActivity();props.onTracked?.(saved.quote.id)}
  }
  async function executeSolana(value:Pending){
    if(lock.current)return
    setCancelled(false);lock.current=true;setBusy(true);setError('');executionError.current='';const owner=props.owner
    let saved:Pending={...value}
    beginPocketOperation(owner,saved.quote.id)
    try{
      props.onPrepared?.(saved)
      save(saved)
      if(!saved.signedTransaction){
        const active=await props.getSolanaSession(value.quote.walletAddress),accessToken=await props.getAccessToken()
        if(!accessToken)throw Error('Sign in to continue.')
        const prepared=await api({action:'execute',quoteToken:value.quoteToken})
        if(currentOwner.current!==owner)return
        const signedTransaction=await signCircleSolanaTransaction({session:active,rawTransaction:prepared.transaction,memo:'Pocket USDT bridge',bridge:{purpose:props.fixedDestination==='base'?'cash':undefined,totalAmount:value.quote.total,asset:'USDT',bridgeId:prepared.bridgeId,destination:value.quote.destination as 'base'|'arbitrum',destinationAddress:value.quote.destinationAddress!,amount:value.quote.amount,accessToken}})
        if(currentOwner.current!==owner)return
        saved={...saved,signedTransaction};save(saved)
      }
      await api({action:'submit',quoteToken:saved.quoteToken,transaction:saved.signedTransaction})
    }catch(e){if(!props.fixedDestination&&!saved.signedTransaction&&isPocketApprovalCancelled(e)){trackPocketOperation(owner,'bridge',saved,'cancelled');save(null);setQuoted(null);setAmount('');setCancelled(true);setError('');return}if(!saved.signedTransaction)trackPocketOperation(owner,'bridge',saved,'failed');if(currentOwner.current===owner){executionError.current=(e as Error).message;setError(executionError.current)}}finally{endPocketOperation(owner,saved.quote.id);lock.current=false;setBusy(false)}
    if(currentOwner.current===owner){setPending(null);pendingRef.current=null;setQuoted(null);setAmount('');setError('');props.onActivity();props.onTracked?.(saved.quote.id)}
  }
  const shortfall=!pending&&(quoted?.sufficientBalance===false||exceedsBalance)
  const locked=busy||preparing||Boolean(pending)
  const canReverse=!props.fixedDestination&&(destination!=='solana'||solanaEnabled)&&(source!=='solana'||solanaDestinationEnabled&&destination==='arbitrum')
  const reverse=()=>{if(locked||!canReverse)return;invalidate();setSource(destination);setDestination(source);setAmount('')}
  const validAmount=/^\d+(\.\d{1,6})?$/.test(amount)&&Number(amount)>0
  const sources=NETWORKS.filter(n=>(!props.fixedDestination||n!==props.fixedDestination)&&(n!=='solana'||solanaEnabled||pending?.quote.source==='solana'))
  const destinations=props.fixedDestination?[props.fixedDestination]:source==='solana'?(['base','arbitrum'] as Network[]).filter(networkEnabled):NETWORKS.filter(n=>n!==source&&(n!=='solana'||(source==='arbitrum'&&solanaDestinationEnabled)||pending?.quote.destination==='solana'))
  return <>
    <PocketBridgeForm cashFunding={props.fixedDestination==='base'} onCancel={async()=>{if(await cancelPocketBridge(props.owner,pending,props.getAccessToken)){invalidate();setAmount('');save(null);setCancelled(true)}}} compact={Boolean(props.fixedDestination)} onReverse={canReverse?reverse:undefined} processing={!!pending} cancelled={cancelled} reviewSheet={!props.fixedDestination} reviewBusy={busy||preparing} feedback={shortfall?undefined:error||notice} onRefresh={()=>{setQuoted(null);void quote(true)}} amountHint={shortfall?'Insufficient funds':undefined} maxLoading={quoting&&maxRequested.current} quoteLoading={quoting} asset="USDT" disabled={locked} source={source} destination={destination} sources={[...(props.bscEnabled?[{value:'bsc',label:'BNB Chain'}]:[]),...sources.map(value=>({value,label:pocketBridgeNetworkLabel(value)})),...(props.outboundEnabled?[{value:'xlayer',label:'X Layer'}]:[])]} destinations={[...(props.bscEnabled?[{value:'bsc',label:'BNB Chain'}]:[]),...destinations.map(value=>({value,label:props.fixedDestination?'Cash balance':pocketBridgeNetworkLabel(value)})),...(props.xlayerEnabled?[{value:'xlayer',label:'X Layer'}]:[])]} onSource={value=>{invalidate();if(value==='bsc'){props.onBsc?.('bsc');return}if(value==='xlayer'){props.onOutbound?.();return}setSource(value as Network);if(value===destination||(destination==='solana'&&value!=='arbitrum')||(value==='solana'&&!['base','arbitrum'].includes(destination)))setDestination(value==='base'?'arbitrum':'base');setAmount('')}} onDestination={value=>{if(props.fixedDestination||value===destination)return;invalidate();if(value==='bsc'){props.onBsc?.(source);return}if(value==='xlayer'){props.onXLayer?.(source);return}setDestination(value as Network)}} balance={balance?.usdt} balanceUnavailable={!!balance?.usdtStale} amount={amount} onAmount={value=>{if(value===amount)return;invalidate();setAmount(value)}} maxDisabled={balance?.usdt===undefined||balance.usdtStale} onMax={()=>{if(balance?.usdt===undefined||balance.usdtStale)return;invalidate();maxRequested.current=true;maxRoute.current=props.owner+'|'+source+'|'+destination;setAmount(bridgeBalanceText(balance.usdt));setMaxRefresh(n=>n+1)}} quote={pending?.quote||quoted?.quote||null}>
      <PocketFundingAction showHint={false} flow="bridge" asset={shortfall?'USDT':null} network={source} locked={locked} onReturn={async()=>{await props.refresh();await quote()}} onCancel={()=>{invalidate();setAmount('')}}>
      {recoveryFailed||(!quoted&&error&&!quoting)?<button type="button" className="pocket-cta-primary w-full" onClick={()=>recoveryFailed?setReload(value=>value+1):void quote(true)}>Continue</button>
      :<PocketSlideAction loadingContent={loading||quoting} approvalRequired={false} onPrepare={prepare} onApprovalBusyChange={setPreparing} status={busy?'pending':'idle'} disabled={loading||locked||quoting||!quoted||!quoted.sufficientBalance} onConfirm={()=>void execute()} labels={{idle:quoteExpired?'Continue':(props.fixedDestination==='base'?'Confirm top-up':'Confirm bridge'),disabled:!validAmount?'Enter bridge amount':loading||quoting?'Updating amount':!quoted||quoteExpired?'Amount unavailable':'Insufficient balance',pending:props.fixedDestination==='base'?confirmingCashTopUp:'Preparing bridge',submitted:props.fixedDestination==='base'?confirmingCashTopUp:'Bridging USDT',successful:props.fixedDestination==='base'?confirmingCashTopUp:'Bridge successful'}}/>}
      </PocketFundingAction>
    </PocketBridgeForm>
  </>
}
