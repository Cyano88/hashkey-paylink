import {nairaOwner} from './naira-access.js'
import {verifiedCashSource,authorizeCashContinuation} from './cash-continuation.js'
import {notifyCashOwner} from './gateway-cash-dispatch.js'
import {fastReview,fastEnabled,fastBatch} from './gateway-fast-base.js'
import {fastProof} from './gateway-fast-proof.js'
import {isAddress,zeroAddress,type Address} from 'viem'
import {randomUUID} from 'node:crypto'
import {createPublicClient,formatUnits,parseUnits,http,type Hex} from 'viem'
import {queryDurablePostgres} from '../render-durable-store.js'
import {circleLinkKey,readCircleLink} from '../privy-circle-link.js'
import {consumePocketPaymentApproval} from './payment-security.js'
import {directDepositReview,depositBatch} from './gateway-deposit.js'
import {verifyBaseDeposit} from './gateway-deposit-proof.js'
import {evmGasRecipient} from '../../src/lib/platformFees.js'

type Wallet={chain:'base'|'arc';userToken:string;walletId:string;walletAddress:string}
const defaults={
 discover:async(chain:'base'|'arc',walletId:string,ref:string)=>(await import('../circle-solana-email.js')).findGatewayDepositTransactions(chain,walletId,ref),
 prepareWallet:async(input:Wallet)=>(await import('../circle-solana-email.js')).prepareGatewayDepositIssue(input),
 verifiedCashSource,notify:notifyCashOwner,
 fastReview,fastProof,fastEnabled,
 baseBalance:async(wallet:string)=>(await import('../circle-solana-email.js')).gatewayBaseUsdcBalance(wallet,'base'),
 available:async(wallet:string)=>(await import('../circle-solana-email.js')).gatewayBaseUsdcBalance(wallet,'arc'),
 query:queryDurablePostgres,read:readCircleLink,quote:directDepositReview,authorize:consumePocketPaymentApproval,
 create:async(p:Wallet&{idempotencyKey:string;refId:string;callData:string})=>
  (await import('../circle-solana-email.js')).createCircleGasStationEvmChallenge(p),
 inspect:async(p:Wallet&{challengeId:string;depositRef:string})=>(await import('../circle-solana-email.js')).readCircleEvmChallenge({...p,depositCheck:true}),
 verify:async(p:Parameters<typeof verifyBaseDeposit>[0])=>{
  const url=p.chain==='arc'?process.env.PRIVATE_RPC_URL_ARC_MAINNET?.trim()||'https://rpc.mainnet.arc.io':process.env.PRIVATE_RPC_URL?.trim()
  if(!url?.startsWith('https://'))throw Error('Base RPC unavailable')
  return verifyBaseDeposit(p,createPublicClient({transport:http(url,{retryCount:0,timeout:4500})}))
 }
}
function check(v:unknown):asserts v{if(!v)throw Error('Recheck deposit')}
const validId=(v:unknown):v is string=>typeof v==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(v)
const recipient=()=>evmGasRecipient({feeRoutingVersion:2}).toLowerCase()
export function depositService(overrides:Partial<typeof defaults>={}){
 const d={...defaults,...overrides}
 const prepareIssue=async(input:Wallet)=>{
  if(overrides.create)return (tx:{callData:string;refId:string;idempotencyKey:string})=>d.create({...input,...tx})
  return d.prepareWallet(input)
 }
 let init:Promise<unknown>|undefined
 async function sql(text:string,args:unknown[]=[]){
  init??=d.query(`CREATE TABLE IF NOT EXISTS pocket_gateway_deposit_v1(
   id uuid PRIMARY KEY, owner text NOT NULL, wallet text NOT NULL, wallet_id text NOT NULL,
   credit text NOT NULL,fee text NOT NULL,recipient text NOT NULL,expires timestamptz NOT NULL,
   state text NOT NULL, active_wallet text UNIQUE,active_owner text UNIQUE,challenge text UNIQUE,hash text UNIQUE,
   due timestamptz, created timestamptz NOT NULL DEFAULT now(),
   CHECK ((state IN ('creating','approval','settling') AND active_owner IS NOT NULL AND active_owner=owner AND active_wallet IS NOT NULL AND active_wallet=wallet)
    OR (state IN ('review','completed','cancelled','expired','failed') AND active_owner IS NULL AND active_wallet IS NULL))
  )`).then(()=>d.query("ALTER TABLE pocket_gateway_deposit_v1 ADD COLUMN IF NOT EXISTS source_chain text NOT NULL DEFAULT 'base' CHECK(source_chain IN ('base','arc')), ADD COLUMN IF NOT EXISTS settlement_checks integer NOT NULL DEFAULT 0, ADD COLUMN IF NOT EXISTS credited_at timestamptz, ADD COLUMN IF NOT EXISTS fixed_debit boolean NOT NULL DEFAULT false, ADD COLUMN IF NOT EXISTS funding_ref text, ADD COLUMN IF NOT EXISTS fast_plan jsonb, ADD COLUMN IF NOT EXISTS arc_hash text UNIQUE, ADD COLUMN IF NOT EXISTS minimum_source text")).then(()=>d.query("CREATE UNIQUE INDEX IF NOT EXISTS pocket_cash_minimum_once ON pocket_gateway_deposit_v1(owner,minimum_source) WHERE minimum_source IS NOT NULL AND state IN ('creating','approval','settling','completed')")).catch(e=>{init=undefined;throw e})
  await init
  return (await d.query(text,args)).rows
 }
 async function current(owner:string){
  const [row]=await sql('SELECT id,state,source_chain FROM pocket_gateway_deposit_v1 WHERE active_owner=$1',[owner])
  return row?{id:row.id,state:row.state,...(row.source_chain==='arc'?{chain:'arc'}:{})}:null
 }
 async function settle(id:string,observedHash?:string){
  // Claim the first check atomically with recording Circle's hash. A racing
  // status request or worker must not acquire the same verification lease.
  const [row]=observedHash?await sql(`UPDATE pocket_gateway_deposit_v1 SET state='settling',hash=$2,
   due=now()+interval '45 seconds',settlement_checks=1 WHERE id=$1 AND state='approval' RETURNING *`,[id,observedHash]):await sql(`UPDATE pocket_gateway_deposit_v1 SET due=now()+interval '45 seconds',settlement_checks=settlement_checks+1
   WHERE id=$1 AND state='settling' AND due<=now() RETURNING *`,[id])
  if(!row)return
  check(row.source_chain==='arc'||row.source_chain==='base')
  let verified=false,arcHash:Hex|null=null
  let pending
  const proofStart=performance.now()
  try{
   if(row.fast_plan){
    check(row.source_chain==='base')
    const {hash,wallet,credit,fee,recipient,fast_plan}=row
    arcHash=await d.fastProof({hash,wallet,credit,fee,recipient,fast_plan})
    verified=!!arcHash
   }else verified=await d.verify({chain:row.source_chain,wallet:row.wallet,credit:row.credit,fee:row.fee,recipient:row.recipient,hash:row.hash as Hex})
  }finally{
   // Keep the lease while checking. A missing receipt or indexing delay can clear quickly on Arc.
   if(!verified&&row.settlement_checks>10){
    const delay=row.settlement_checks>40?1800:300
    await sql("UPDATE pocket_gateway_deposit_v1 SET due=now()+($3::integer * interval '1 second') WHERE id=$1 AND state='settling' AND settlement_checks=$2",[id,row.settlement_checks,delay])
   }
   if(!verified&&(row.source_chain==='arc'||row.fast_plan)&&row.settlement_checks<=5){
    // Measure cadence from the start of each proof. A slow provider read
    // already spent part of the interval. Always leave a second between calls.
    const interval=[2000,3000,5000,10000,20000][row.settlement_checks-1]
    const retryMs=Math.max(1000,interval-Math.floor(performance.now()-proofStart))
    // Reuse the state only when this lease still owns the retry. On a race
    // leave it undefined so status reloads the winning row.
    pending=(await sql("UPDATE pocket_gateway_deposit_v1 SET due=now()+($3::integer * interval '1 millisecond') WHERE id=$1 AND state='settling' AND settlement_checks=$2 RETURNING state,$3::integer AS retry_ms",[id,row.settlement_checks,retryMs]))[0]
   }
  }
  if(verified){
   const [credited]=await sql(`UPDATE pocket_gateway_deposit_v1 SET state='completed',active_owner=NULL,active_wallet=NULL,due=NULL,credited_at=now(),arc_hash=$3
    WHERE id=$1 AND state='settling' AND hash=$2 RETURNING owner,state,credit,fee,hash,source_chain,(fast_plan IS NOT NULL) AS fast_plan`,[id,row.hash,arcHash])
   if(credited&&d.query===defaults.query)d.notify(credited.owner,id)
   return credited
  }
  return pending
 }
 async function recoverDeposit(row:{id:string;wallet_id:string;wallet:string;source_chain:'base'|'arc'}){
  check(validId(row.id)&&!!row.wallet_id&&isAddress(row.wallet)&&(row.source_chain==='base'||row.source_chain==='arc'))
  const ref='gateway:'+row.id
  const records=await d.discover(row.source_chain,row.wallet_id,ref)
  if(!Array.isArray(records)||records.length!==1)return
  const tx=records[0]
  if(tx?.refId!==ref||tx.walletId!==row.wallet_id||tx.blockchain!==row.source_chain.toUpperCase()||
     tx.operation!=='CONTRACT_EXECUTION'||(tx.sourceAddress&&String(tx.sourceAddress).toLowerCase()!==row.wallet.toLowerCase()))return
  if(typeof tx.txHash==='string'&&/^0x[0-9a-f]{64}$/i.test(tx.txHash)){
   // Only a candidate. The existing receipt and Gateway verification must still pass.
   const [saved]=await sql(`UPDATE pocket_gateway_deposit_v1 SET state='settling',hash=$2,due=now(),settlement_checks=0
    WHERE id=$1 AND state IN ('creating','approval') AND hash IS NULL RETURNING id`,[row.id,tx.txHash.toLowerCase()])
   if(saved)await settle(row.id)
  }else if(['FAILED','DENIED','CANCELLED'].includes(String(tx.state))&&(tx.txHash==null||tx.txHash==='')&&typeof tx.id==='string'&&tx.id){
   await sql("UPDATE pocket_gateway_deposit_v1 SET state=$2,active_owner=NULL,active_wallet=NULL,due=NULL WHERE id=$1 AND state IN ('creating','approval') AND hash IS NULL",[row.id,tx.state==='CANCELLED'?'cancelled':'failed'])
  }
 }
 async function drain(){
  await sql("DELETE FROM pocket_gateway_deposit_v1 WHERE state='review' AND expires<now()-interval '1 day'")
  const rows=await sql("SELECT id FROM pocket_gateway_deposit_v1 WHERE state='settling' AND due<=now() ORDER BY due LIMIT 3")
  const recover=await sql(`WITH candidates AS (
   SELECT id FROM pocket_gateway_deposit_v1 WHERE state IN ('creating','approval') AND hash IS NULL
   AND COALESCE(due,created+interval '30 seconds')<=now() ORDER BY COALESCE(due,created) LIMIT 3 FOR UPDATE SKIP LOCKED)
   UPDATE pocket_gateway_deposit_v1 g SET settlement_checks=settlement_checks+1,
   due=now()+CASE WHEN settlement_checks<5 THEN interval '1 minute' WHEN settlement_checks<12 THEN interval '5 minutes' ELSE interval '30 minutes' END
   FROM candidates c WHERE g.id=c.id RETURNING g.id,g.wallet_id,g.wallet,g.source_chain`)
  const results=await Promise.allSettled([...rows.map(r=>settle(r.id)),...recover.map(({id,wallet_id,wallet,source_chain})=>recoverDeposit({id,wallet_id,wallet,source_chain}))])
  if(results.some(r=>r.status==='rejected'))throw Error('Deposit reconciliation deferred')
 }
 async function handle(owner:string,b:Record<string,unknown>,chain:'base'|'arc'='base',profileGate?:Promise<boolean>){
  // Only quote reads are eligible for overlap. Never enter another action speculatively.
  if(profileGate)check(chain==='base'&&b?.action==='deposit-review'&&b.fast===true)
  if(owner&&b?.action==='deposit-active'&&Object.keys(b).length===1)return await current(owner)??{state:'idle'}
  check(owner&&b&&typeof b.userToken==='string'&&b.userToken.trim()&&b.userToken.length<=8000)
  const {action,userToken}=b
  const link=await d.read(circleLinkKey(owner,chain,'payment'))
  check(link&&link.privyUserId===owner&&link.chain===chain&&link.purpose==='payment'&&link.circleBlockchain===chain.toUpperCase()&&link.circleWalletId)
  const wallet=link.circleWalletAddress.toLowerCase()
  const input:Wallet={chain,walletId:link.circleWalletId,walletAddress:wallet,userToken}
  const read=async()=>link
  const arcLink=async()=>{
   const a=await d.read(circleLinkKey(owner,'arc','payment'))
   check(a&&a.privyUserId===owner&&a.chain==='arc'&&a.purpose==='payment'&&a.circleBlockchain==='ARC'&&
    a.circleWalletId&&isAddress(a.circleWalletAddress)&&a.circleWalletAddress!==zeroAddress)
   return {arc:a.circleWalletAddress.toLowerCase() as Address,arcId:a.circleWalletId}
  }
  if(action==='deposit-review'){
   const fast=b.fast===true
   const naira=b.nairaRef
   if(fast)check(chain==='base'&&d.fastEnabled()&&(b.budget===undefined||naira!==undefined))
   if(naira!==undefined){
    check(fast&&nairaOwner(owner)&&process.env.POCKET_NAIRA_FUNDING==='true'&&typeof naira==='string'&&/^pcng-[a-f0-9]{32}$/.test(naira))
    check(Object.keys(b).length===5&&typeof b.budget==='string'&&/^[1-9][0-9]{0,15}$/.test(b.budget))
    // The client echoes the expected budget. Only a verified, owner-bound
    // delivery can determine what the Circle approval is allowed to debit.
    if(profileGate)check(await profileGate)
    const [order]=await sql(`SELECT delivery->>'amount' AS amount FROM pocket_personal_ngn_orders
     WHERE reference=$1 AND owner=$2 AND lower(intent->>'wallet')=$3
       AND state='ready_for_review' AND proof IS NOT NULL`,[naira,owner,wallet])
    check(order&&typeof order.amount==='string'&&/^\d{1,10}(\.\d{1,6})?$/.test(order.amount))
    const settled=parseUnits(order.amount,6)
    check(settled>=1000000n&&settled<=BigInt(Number.MAX_SAFE_INTEGER)&&String(settled)===b.budget)
    const [used]=await sql("SELECT id,state,credit,fee,hash,source_chain FROM pocket_gateway_deposit_v1 WHERE owner=$1 AND minimum_source=$2 AND state IN ('creating','approval','settling','completed')",[owner,'ngn:'+naira])
    if(used?.state==='completed')return {id:used.id,state:'completed',receipt:{
     credit:used.credit,fee:used.fee,txHash:used.hash,chain:used.source_chain,fast:true
    }}
    if(used)return {id:used.id,state:used.state}
    const [pending,dest]=await Promise.all([current(owner),arcLink()])
    if(pending)throw Error('Existing deposit in progress')
    let credit=settled/2n
    for(let attempt=0;attempt<4;attempt++){
     const quote=await d.fastReview(input,dest.arc,dest.arcId,String(credit))
     if(quote.code)return {state:quote.code}
     const fee=BigInt(quote.fee)
     check(fee>0n&&fee<settled&&quote.credit===String(credit)&&BigInt(quote.debit)===credit+fee)
     if(credit+fee!==settled){credit=settled-fee;continue}
     const expires=Math.min(Date.now()+quote.validMs,quote.plan.expiry-30000)
     check(expires>Date.now())
     const id=randomUUID()
     // The existing partial unique index claims this source atomically on
     // confirmation. Cancelled or expired reviews do not consume it.
     await sql(`INSERT INTO pocket_gateway_deposit_v1(id,owner,wallet,wallet_id,credit,fee,recipient,expires,state,source_chain,fast_plan,minimum_source)
       VALUES ($1,$2,$3,$4,$5,$6,$7,to_timestamp($8::double precision/1000),'review','base',$9,$10)`,
       [id,owner,wallet,input.walletId,quote.credit,quote.fee,recipient(),expires,JSON.stringify(quote.plan),'ngn:'+naira])
     return {state:'review',id,fast:true,credit:quote.credit,fee:quote.fee,debit:quote.debit,validMs:expires-Date.now()}
    }
    throw Object.assign(Error('Quote changed'),{code:'DEPOSIT_FEE_UNSTABLE'})
   }
   const fixed=chain==='arc'&&typeof b.budget==='string'
   const units=fixed?b.budget:b.credit
   const ref=b.fundingRef
   if(ref!==undefined)check(fixed&&typeof ref==='string'&&/^(?:0x[0-9a-fA-F]{64}|[a-zA-Z0-9_-]{1,128})$/.test(ref))
   check(typeof units==='string'&&/^[1-9][0-9]{0,15}$/.test(units)&&BigInt(units)<=BigInt(Number.MAX_SAFE_INTEGER)&&Object.keys(b).length===(ref===undefined&&!fast?3:4)+Number(b.maxBudget!==undefined)+Number(b.conversionRef!==undefined))
   const max=b.maxBudget,conversion=b.conversionRef
   if(max!==undefined)check(fast&&typeof max==='string'&&/^[1-9][0-9]{0,15}$/.test(max)&&BigInt(max)>=BigInt(units))
   if(conversion!==undefined)check(fast&&max!==undefined&&typeof conversion==='string'&&/^(swap|stable):[a-zA-Z0-9_-]{1,128}$/.test(conversion))
   const budget=typeof max==='string'?max:units
   const source=fast?conversion:ref
   // Independent reads. A pending deposit always takes precedence, even
   // if its current Arc link is temporarily unavailable.
   const [pending,destination]=await Promise.all([
    current(owner),fast?arcLink().catch(()=>null):null
   ])
   if(pending){
    if(fast&&pending.chain==='arc')throw Object.assign(Error('Arc deposit in progress'),{code:'ARC_DEPOSIT_PENDING'})
    check((pending.chain??'base')===chain)
    return pending
   }
   let minimumSource:string|null=null
   if(BigInt(budget)<1000000n){
    if(typeof source!=='string'||!await d.verifiedCashSource(owner,wallet,chain,source,budget))return {state:'minimum'}
    minimumSource=chain+':'+source
    const [used]=await sql("SELECT 1 FROM pocket_gateway_deposit_v1 WHERE owner=$1 AND minimum_source=$2 AND state IN ('creating','approval','settling','completed')",[owner,minimumSource])
    if(used)return {state:'minimum'}
   }
   const start=Date.now()
   if(fast)check(destination)
   const q=destination?await d.fastReview(input,destination.arc,destination.arcId,units):await d.quote(owner,units,userToken,{read},chain,fixed)
   // No signable review can be created until the live profile and route checks pass.
   if(profileGate)check(await profileGate)
   if(q.code)return {state:q.code}
   if(fixed)check(q.debit===units&&BigInt(q.credit)>0n&&BigInt(q.fee)>0n&&BigInt(q.credit)+BigInt(q.fee)===BigInt(units))
   // Preserve Circle's signing margin. Do not spend the review window generating the quote.
   const expires=fast&&'plan' in q?Math.min(Date.now()+q.validMs,q.plan.expiry-30000):fixed?Math.min(start+30000,Date.now()+q.validMs):start+q.validMs
   check(expires>Date.now())
   const id=randomUUID()
   // Max probes a smaller credit to learn the fee. Never persist a signable probe.
   if(fast&&max!==undefined&&q.debit!==max&&BigInt(q.debit)<1000000n)
    return {state:'review',id,fast:true,credit:q.credit,fee:q.fee,debit:q.debit,validMs:Math.min(30000,expires-start)}
   if(minimumSource&&q.debit!==budget)return {state:'minimum'}
   await sql(`INSERT INTO pocket_gateway_deposit_v1(id,owner,wallet,wallet_id,credit,fee,recipient,expires,state,source_chain,fixed_debit,funding_ref,fast_plan,minimum_source)
    VALUES ($1,$2,$3,$4,$5,$6,$7,to_timestamp($8::double precision/1000),'review',$9,$10,$11,$12,$13)`,
    [id,owner,wallet,input.walletId,q.credit,q.fee,recipient(),expires,chain,fixed,ref??null,'plan' in q?JSON.stringify(q.plan):null,minimumSource])
   return {state:'review',id,...(fast?{fast:true}:{}),credit:q.credit,fee:q.fee,debit:q.debit,validMs:Math.min(30000,expires-(fixed?start:Date.now()))}
  }
  const id=b.id
  check(validId(id)&&['deposit-confirm','deposit-status'].includes(String(action)))
  const get=async()=>{
   const [row]=await sql('SELECT * FROM pocket_gateway_deposit_v1 WHERE id=$1 AND owner=$2 AND wallet=$3 AND wallet_id=$4 AND source_chain=$5',[id,owner,wallet,input.walletId,chain])
   check(row)
   return row
  }
  const row=await get()
  if(action==='deposit-confirm'&&b.resume!==true&&row.state==='review'){
   if(BigInt(row.credit)+BigInt(row.fee)<1000000n&&!row.minimum_source)return {state:'expired',id}
   if(chain==='base'&&!row.fast_plan&&process.env.POCKET_GATEWAY_BASE_DEPOSIT==='false')return {state:'expired',id}
   check(typeof b.approval==='string'&&Object.keys(b).length===4)
   if(new Date(row.expires).getTime()<=Date.now())return {state:'expired',id}
   const preparing=Date.now()
   let issue:Awaited<ReturnType<typeof prepareIssue>>
   if(row.fast_plan){
    const plan=row.fast_plan
    if(chain!=='base'||!d.fastEnabled()||plan.expiry<=Date.now()+30000)return {state:'expired',id}
    const [arc,balance,prepared]=await Promise.all([arcLink(),d.baseBalance(wallet),prepareIssue(input)])
    issue=prepared
    if(arc.arc!==plan.arc||arc.arcId!==plan.arcId||balance<BigInt(row.credit)+BigInt(row.fee))return {state:'expired',id}
   }else if(row.fixed_debit){
    // Reuse the exact server-simulated batch within its original 30-second window.
    if(chain!=='arc')return {state:'expired',id}
    const [balance,prepared]=await Promise.all([d.available(wallet),prepareIssue(input)])
    if(balance<BigInt(row.credit)+BigInt(row.fee))return {state:'expired',id}
    issue=prepared
   }else{
    const [q,prepared]=await Promise.all([d.quote(owner,row.credit,userToken,{read:d.read},chain),prepareIssue(input)])
    issue=prepared
    if(q.code||q.fee!==row.fee||q.credit!==row.credit)return {state:'expired',id}
   }
   const latest=await d.read(circleLinkKey(owner,chain,'payment'))
   if((row.fast_plan&&row.fast_plan.expiry<=Date.now()+30000)||recipient()!==row.recipient||
    latest?.circleWalletId!==input.walletId||latest?.circleWalletAddress.toLowerCase()!==wallet)return {state:'expired',id}
   const callData=row.fast_plan?fastBatch(row.fast_plan,wallet as Address,BigInt(row.credit),BigInt(row.fee)):depositBatch(BigInt(row.credit),BigInt(row.fee),chain)
   const authorizing=Date.now()
   const approved=b.approval.startsWith('cash:')
    ?await authorizeCashContinuation(b.approval,{owner,wallet,chain,credit:row.credit,fee:row.fee,fast:!!row.fast_plan,fixed:!!row.fixed_debit,ref:row.funding_ref})
    :await d.authorize(b.approval,owner)
   if(!approved)return {state:'unauthorized',id}
   // Commit the exclusive marker before requesting a Circle challenge. Never retry an ambiguous dispatch.
   const [lock]=await sql(`UPDATE pocket_gateway_deposit_v1 SET state='creating',active_wallet=wallet,active_owner=owner
    WHERE id=$1 AND state='review' AND expires>clock_timestamp() RETURNING id`,[id])
   if(!lock){
    const latestState=(await get()).state
    return {state:latestState==='review'?'expired':latestState,id}
   }
   const issuing=Date.now()
   const challenge=await issue({callData,refId:'gateway:'+id,idempotencyKey:id})
   check(typeof challenge.challengeId==='string'&&/^[a-zA-Z0-9_-]{1,256}$/.test(challenge.challengeId))
   await sql("UPDATE pocket_gateway_deposit_v1 SET state='approval',challenge=$2 WHERE id=$1 AND state='creating'",[id,challenge.challengeId])
   if(Date.now()-preparing>=500)console.info('[gateway] challenge ms','prepare',authorizing-preparing,
    'authorize',issuing-authorizing,'issue',Date.now()-issuing)
   return {id,state:'approval',challengeId:challenge.challengeId}
  }
  let observedHash:string|undefined
  const resume=action==='deposit-confirm'&&b.resume===true
  if((action==='deposit-status'||resume)&&row.state==='approval'){
   const depositRef='gateway:'+id
   const observed=await d.inspect({...input,challengeId:row.challenge,depositRef})
   // The signing window can outlive the fast burn quote. Require an unsigned
   // Circle challenge AND a successful empty lookup for this exact reference.
   // Never infer non-submission from age, dismissal or a failed provider read.
   if(observed.status==='awaiting_approval'&&chain==='base'&&row.fast_plan&&
      Number.isSafeInteger(row.fast_plan.expiry)&&row.fast_plan.expiry>0&&row.fast_plan.expiry+30000<Date.now()){
    const records=await d.discover(chain,input.walletId,depositRef)
    if(Array.isArray(records)&&records.length===0){
     await sql(`UPDATE pocket_gateway_deposit_v1 SET state='expired',active_owner=NULL,active_wallet=NULL,due=NULL
      WHERE id=$1 AND owner=$2 AND wallet_id=$3 AND challenge=$4 AND state='approval' AND hash IS NULL
      AND expires<clock_timestamp()`,[id,owner,input.walletId,row.challenge])
    }
    const latest=await get()
    if(latest.state==='expired')return {id,state:'expired'}
   }
   if(observed.status==='awaiting_approval'&&((chain==='arc'&&row.fixed_debit)||(row.fast_plan&&row.fast_plan.expiry>Date.now()+15000&&d.fastEnabled()))){
    const latest=await get()
    if(latest.state==='approval'&&latest.challenge===row.challenge){
     if(!resume)return {id,state:'approval',unsigned:{credit:row.credit,fee:row.fee,...(row.fast_plan?{fast:true}:{})}}
     if(row.fast_plan){
      const target=await arcLink()
      check(target.arc===row.fast_plan.arc&&target.arcId===row.fast_plan.arcId)
     }
     check(typeof b.approval==='string'&&await d.authorize(b.approval,owner))
     return {id,state:'approval',challengeId:row.challenge}
    }
   }
   if(observed.status==='failed'&&'notSubmitted' in observed&&observed.notSubmitted){
    const outcome=observed.approvalOutcome==='cancelled'?'cancelled':observed.approvalOutcome==='expired'?'expired':'failed'
    await sql("UPDATE pocket_gateway_deposit_v1 SET state=$2,active_owner=NULL,active_wallet=NULL WHERE id=$1 AND state='approval'",[id,outcome])
   }else if('txHash' in observed&&typeof observed.txHash==='string'&&/^0x[a-f0-9]{64}$/i.test(observed.txHash)){
    observedHash=observed.txHash.toLowerCase()
    if(resume)await sql("UPDATE pocket_gateway_deposit_v1 SET state='settling',hash=$2,due=now(),settlement_checks=0 WHERE id=$1 AND state='approval'",[id,observedHash])
   }
  }
  const checked=action==='deposit-status'&&(observedHash||row.state==='settling')?await settle(id,observedHash):undefined
  const final=checked??(row.state==='completed'?row:await get())
  if(final.state==='completed')return {id,state:'completed',receipt:{
   credit:final.credit,fee:final.fee,txHash:final.hash,chain:final.source_chain,...(final.fast_plan?{fast:true}:{})
  }}
  if(action==='deposit-status'&&final.state==='settling'&&checked?.retry_ms)return {id,state:'settling',retryMs:checked.retry_ms}
  return {id,state:final.state==='review'?'expired':final.state}
 }
 async function cashEvents(owner:string){
  return sql(`SELECT id,state,credit,hash,extract(epoch FROM credited_at)*1000 AS credited_ms
   FROM pocket_gateway_deposit_v1 WHERE owner=$1 AND (source_chain='arc' OR fast_plan IS NOT NULL) AND hash IS NOT NULL
   AND (state='settling' OR (state='completed' AND credited_at>=now()-interval '24 hours'))`,[owner])
 }
 async function cashHistory(owner:string){
  const rows=await sql("SELECT id,hash,credit,fee,funding_ref,source_chain,extract(epoch FROM coalesce(credited_at,created))*1000 AS ts FROM pocket_gateway_deposit_v1 WHERE owner=$1 AND (source_chain='arc' OR fast_plan IS NOT NULL) AND state='completed' AND hash IS NOT NULL ORDER BY coalesce(credited_at,created) DESC LIMIT 500",[owner])
  return rows.flatMap(r=>{
   if(typeof r.id!=='string'||typeof r.hash!=='string'||!/^0x[a-f0-9]{64}$/i.test(r.hash)||typeof r.credit!=='string'||typeof r.fee!=='string'||!/^\d+$/.test(r.credit)||!/^\d+$/.test(r.fee)||!Number.isFinite(Number(r.ts)))return []
   const credit=formatUnits(BigInt(r.credit),6)
   return [{eventId:'gateway:'+r.id,providerReference:r.id,txHash:r.hash,ts:Math.floor(Number(r.ts)),chain:r.source_chain==='base'?'base':'arc',source:'gateway-deposit',direction:'in' as const,
    payer:'Pocket wallet',memo:'Added to cash balance',activityLabel:'Pocket Cash',paycrestStatus:'completed',destination:'arc',
    assetSymbol:'USDC',destinationAsset:'USDC',amount:formatUnits(BigInt(r.credit)+BigInt(r.fee),6),cashFunding:true,cashReceivedAmount:credit,
    receivedAmount:credit,feeAmount:formatUnits(BigInt(r.fee),6),feeAsset:'USDC',...(typeof r.funding_ref==='string'?{cashSourceRef:r.funding_ref}:{})}]
  })
 }
 return {handle,drain,cashEvents,cashHistory}
}
export const baseDeposits=depositService()
