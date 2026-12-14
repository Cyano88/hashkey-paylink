import {createHmac,randomUUID} from 'node:crypto'
import type {Request,Response} from 'express'
import {Connection,PublicKey,VersionedTransaction} from '@solana/web3.js'
import bs58 from 'bs58'
import {getRpc} from '../relay-solana.js'
import {verifiedPrivyUser,circleLinkKey,readCircleLink} from '../privy-circle-link.js'
import {claimCirclePocketAction,findCirclePocketAction,listCirclePocketActions,recordCirclePocketAction} from '../circle-pocket-action-journal.js'
import {createCircleNativeSolanaChallenge} from '../circle-solana-email.js'
import {verifyNativeSolanaSwapSignature} from './native-solana-swap-preflight.js'
import {reconcileWorldOrder} from './world-prediction-reconciliation.js'

export function verifiedWorldConversion(input:bigint,minimum:bigint,spent:bigint,received:bigint){
  return input>0n&&minimum>0n&&spent===input&&received>=minimum
}
const actionName='wallet.world-cash-withdrawal'
const endpoint='https://dev-quote-api.dflow.net/order'
const mainnetGenesis='5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d'
const cashMint='CASHx9KJUStyftLFWGvEVf59SGeG9sh5FfcnZMVPCASH'
const usdcMint='EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v'
const legacyToken='TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA'
const token2022='TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb'
const associatedToken='ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL'
const minAmount=500000n
const ttl=25_000
let mainnetCheckedAt=0
let mainnetCheck:Promise<void>|undefined
let publicStatusRpc:Connection|undefined

type CashWithdrawalQuote={deposit?:boolean;id:string;ownerId:string;walletId:string;walletAddress:string;inputUnits:string;outputUnits:string;minimumOutputUnits:string;reviewedTransaction:string;blockhash:string;lastValidBlockHeight:number;feeLamports:number;fundingLamports:number;availableSolLamports:number;issuedAt:number;expiresAt:number}
function seal(q:CashWithdrawalQuote){const secret=process.env.POCKET_WORLD_QUOTE_SECRET||'';if(secret.length<32)throw Error('Withdrawal quote signing unavailable.');const payload=Buffer.from(JSON.stringify(q)).toString('base64url');return payload+'.'+createHmac('sha256',secret).update('pocket:world-cash-withdrawal:v1:'+payload).digest('base64url')}
function open(token:string,ownerId:string,now=Date.now(),recovery=false):CashWithdrawalQuote{const [payload,signature]=String(token||'').split('.');const secret=process.env.POCKET_WORLD_QUOTE_SECRET||'';if(secret.length<32||!payload||!signature)throw Object.assign(Error('Invalid withdrawal review.'),{status:400});const expected=createHmac('sha256',secret).update('pocket:world-cash-withdrawal:v1:'+payload).digest();const received=Buffer.from(signature,'base64url');if(received.length!==expected.length||!expected.equals(received))throw Object.assign(Error('Invalid withdrawal review.'),{status:400});let q:CashWithdrawalQuote;try{q=JSON.parse(Buffer.from(payload,'base64url').toString('utf8'))}catch{throw Object.assign(Error('Invalid withdrawal review.'),{status:400})}if(q.ownerId!==ownerId)throw Object.assign(Error('Withdrawal review owner mismatch.'),{status:403});if(!recovery&&now>=q.expiresAt)throw Object.assign(Error('This review expired. Get a fresh estimate.'),{status:409});return q}
function units(value:unknown){const s=String(value??'');return /^[1-9][0-9]{0,14}$/.test(s)?BigInt(s):null}
function decodeTokenAccount(data:Buffer,program:string,wallet:string){if(![legacyToken,token2022].includes(program)||data.length<72||data.subarray(32,64).toString('hex')!==new PublicKey(wallet).toBuffer().toString('hex'))return null;return {mint:new PublicKey(data.subarray(0,32)).toBase58(),amount:data.readBigUInt64LE(64)}}
function simData(value:any):Buffer|null{if(!value)return null;const raw=Array.isArray(value.data)?value.data[0]:null;return typeof raw==='string'?Buffer.from(raw,'base64'):null}
function simulationFailureReason(error:unknown){
  if(typeof error==='string'&&['BlockhashNotFound','AccountNotFound','InsufficientFundsForRent','InvalidAccountForFee','AlreadyProcessed'].includes(error))return error
  if(error&&typeof error==='object'&&'InstructionError'in error){
    const value=(error as {InstructionError?:unknown}).InstructionError
    if(Array.isArray(value)&&Number.isInteger(value[0])){
      const detail=value[1]
      if(detail&&typeof detail==='object'&&'Custom'in detail&&Number.isInteger((detail as {Custom?:unknown}).Custom))return `instruction_${value[0]}_custom_${(detail as {Custom:number}).Custom}`
      return `instruction_${value[0]}_failed`
    }
  }
  return 'transaction_rejected'
}
function review(q:CashWithdrawalQuote){const requiredSolLamports=q.feeLamports+q.fundingLamports;return {deposit:q.deposit===true,inputUnits:q.inputUnits,outputUnits:q.outputUnits,minimumOutputUnits:q.minimumOutputUnits,feeLamports:q.feeLamports,fundingLamports:q.fundingLamports,requiredSolLamports,availableSolLamports:q.availableSolLamports,sufficientSol:q.availableSolLamports>=requiredSolLamports,expiresAt:q.expiresAt}}
async function assertMainnet(rpc:Connection){
  if(Date.now()-mainnetCheckedAt<60_000)return
  if(!mainnetCheck)mainnetCheck=rpc.getGenesisHash().then(hash=>{if(hash!==mainnetGenesis)throw Error('Wrong Solana network.');mainnetCheckedAt=Date.now()}).finally(()=>{mainnetCheck=undefined})
  await mainnetCheck
}
async function reconcilePendingWorldOrders(ownerId:string,walletAddress:string){
  const pending=await listCirclePocketActions(ownerId,500,'wallet.world-order',true)
  const matching=pending.filter(record=>record.metadata?.network==='solana'&&record.metadata?.walletAddress===walletAddress)
  if(!matching.length)return false
  for(const record of matching)await reconcileWorldOrder(record)
  return (await listCirclePocketActions(ownerId,500,'wallet.world-order',true))
    .some(record=>record.metadata?.network==='solana'&&record.metadata?.walletAddress===walletAddress)
}

export default async function worldCashWithdrawal(req:Request,res:Response){
  res.setHeader('Cache-Control','private, no-store')
  try{
    if(req.method!=='POST')return res.status(405).json({ok:false,error:'Method not allowed.'})
    const enabled=String(process.env.POCKET_WORLD_QUOTE_SECRET||'').trim().length>=32
    if(!enabled)return res.status(404).json({ok:false,error:'Portfolio withdrawals are not available.'})
    const {userId:ownerId}=await verifiedPrivyUser(req)
    const link=await readCircleLink(circleLinkKey(ownerId,'solana','payment'))
    if(!link||link.privyUserId!==ownerId||link.chain!=='solana'||(link.purpose??'payment')!=='payment'||link.circleBlockchain!=='SOL')return res.status(409).json({ok:false,error:'Reconnect your Solana wallet.'})
    const action=String(req.body?.action||'')
    if(!['quote','execute','submit','status','cancel'].includes(action))return res.status(400).json({ok:false,error:'Unsupported withdrawal action.'})
    const rpc=new Connection(getRpc(),'confirmed')
    await assertMainnet(rpc)
    if(req.body.cashFlow!==undefined&&!['deposit','withdraw'].includes(req.body.cashFlow))return res.status(400).json({ok:false,error:'Invalid transfer direction.'})
    const deposit=req.body.cashFlow==='deposit'
    const sourceMint=deposit?usdcMint:cashMint,destinationMint=deposit?cashMint:usdcMint
    const sourceProgram=deposit?legacyToken:token2022,destinationProgram=deposit?token2022:legacyToken
    if(action==='quote'){
      const input=units(req.body.inputUnits)
      if(input===null||input<minAmount)throw Object.assign(Error(deposit?'Enter at least 0.50 USDC.':'Enter at least 0.50 CASH.'),{status:400})
      const wallet=new PublicKey(link.circleWalletAddress)
      const cashAccounts=await rpc.getTokenAccountsByOwner(wallet,{programId:new PublicKey(sourceProgram)})
      const available=cashAccounts.value.reduce((sum,row)=>{const token=decodeTokenAccount(row.account.data,sourceProgram,wallet.toBase58());return sum+(token?.mint===sourceMint?token.amount:0n)},0n)
      if(input>available)throw Object.assign(Error(deposit?'Not enough USDC in your Solana wallet.':'Not enough CASH to withdraw this amount.'),{status:409})
      if(await reconcilePendingWorldOrders(ownerId,wallet.toBase58()))return res.status(409).json({ok:false,error:'Another action from this wallet is still being confirmed. Check Activity before trying again.'})
      const url=new URL(endpoint)
      url.search=new URLSearchParams({inputMint:sourceMint,outputMint:destinationMint,amount:input.toString(),userPublicKey:wallet.toBase58(),slippageBps:'50'}).toString()
      const response=await fetch(url,{headers:{accept:'application/json','user-agent':'HashPayLink/1.0'},redirect:'error',signal:AbortSignal.timeout(15000),cache:'no-store'})
      if(!response.ok)throw Object.assign(Error('Cash withdrawal quote is unavailable.'),{status:503})
      const data=await response.json() as Record<string,unknown>
      const output=units(data.outAmount),minimum=units(data.minOutAmount??data.otherAmountThreshold),raw=String(data.transaction||''),lastValid=Number(data.lastValidBlockHeight)
      if((deposit&&data.executionMode!=='sync')||data.inputMint!==sourceMint||data.outputMint!==destinationMint||String(data.inAmount)!==input.toString()||output===null||minimum===null||minimum>output||!raw||raw.length>1644||!Number.isSafeInteger(lastValid)||lastValid<=0)throw Object.assign(Error('Cash withdrawal quote could not be verified.'),{status:503})
      const bytes=Buffer.from(raw,'base64')
      if(bytes.toString('base64')!==raw||bytes.length>1232)throw Object.assign(Error('Cash withdrawal transaction is invalid.'),{status:503})
      const tx=VersionedTransaction.deserialize(bytes)
      if(tx.message.version!==0||tx.message.header.numRequiredSignatures!==1||tx.signatures.length!==1||tx.signatures[0].some(value=>value!==0)||tx.message.staticAccountKeys[0].toBase58()!==wallet.toBase58()||!tx.message.recentBlockhash)throw Object.assign(Error('Cash withdrawal transaction could not be verified.'),{status:503})
      const tables=[]
      for(const item of tx.message.addressTableLookups){const table=await rpc.getAddressLookupTable(item.accountKey,{commitment:'confirmed'});if(!table.value||!table.value.isActive())throw Object.assign(Error('Cash withdrawal route expired. Get a fresh estimate.'),{status:409});tables.push(table.value)}
      const keys=tx.message.getAccountKeys({addressLookupTableAccounts:tables})
      const writable=Array.from({length:keys.length},(_,index)=>({index,key:keys.get(index)!})).filter(item=>tx.message.isAccountWritable(item.index)).map(item=>item.key)
      if(writable.length===0||writable.length>64||!writable.some(key=>key.equals(wallet)))throw Object.assign(Error('Cash withdrawal transaction could not be verified.'),{status:503})
      const before=await rpc.getMultipleAccountsInfoAndContext(writable,{commitment:'confirmed'})
      const sourceAccounts=cashAccounts.value.map(row=>row.pubkey).filter(key=>writable.some(write=>write.equals(key)))
      if(!sourceAccounts.some(key=>before.value[writable.findIndex(write=>write.equals(key))]))throw Object.assign(Error('Payment account is unavailable.'),{status:409})
      // The route is unsigned. Use a finalized blockhash from our own RPC for
      // the fee check, simulation, approval bytes and expiry tracking together.
      const [lifetime,height]=await Promise.all([
        rpc.getLatestBlockhashAndContext('finalized'),
        rpc.getBlockHeight('confirmed'),
      ])
      if(height>lastValid)throw Object.assign(Error('The withdrawal estimate expired. Tap Continue for a fresh estimate.'),{status:409})
      tx.message.recentBlockhash=lifetime.value.blockhash
      const reviewedTransaction=Buffer.from(tx.serialize()).toString('base64')
      const fee=(await rpc.getFeeForMessage(tx.message,'confirmed')).value
      if(!Number.isSafeInteger(fee)||fee===null||fee<=0)throw Object.assign(Error('Network fee is unavailable.'),{status:503})
      const outputInfo=await rpc.getAccountInfo(new PublicKey(destinationMint),{commitment:'confirmed'})
      if(!outputInfo||outputInfo.owner.toBase58()!==destinationProgram)throw Object.assign(Error('Destination account could not be verified.'),{status:503})
      const [destinationAta]=PublicKey.findProgramAddressSync([wallet.toBuffer(),new PublicKey(destinationProgram).toBuffer(),new PublicKey(destinationMint).toBuffer()],new PublicKey(associatedToken))
      const destinationExists=await rpc.getAccountInfo(destinationAta,{commitment:'confirmed'})
      let rent=destinationExists?0:await rpc.getMinimumBalanceForRentExemption(deposit?170:165,'confirmed')
      const walletIndex=writable.findIndex(key=>key.equals(wallet))
      const walletBefore=before.value[walletIndex]?.lamports??0
      const required=fee+rent
      if(walletBefore<required){
        const shortfall=((required-walletBefore)/1e9).toFixed(9).replace(/0+$/,'').replace(/\.$/,'')
        throw Object.assign(Error('Receive at least '+shortfall+' more SOL on Solana to cover the withdrawal costs, then tap Continue.'),{status:409})
      }
      const simulated=await rpc.simulateTransaction(tx,{commitment:'confirmed',sigVerify:false,replaceRecentBlockhash:false,minContextSlot:Math.max(before.context.slot,lifetime.context.slot),accounts:{encoding:'base64',addresses:writable.map(key=>key.toBase58())}})
      const after=simulated.value.accounts
      if(simulated.value.err||!after||after.length!==writable.length){
        console.warn('[world-cash-withdrawal] quote simulation rejected',{reason:simulated.value.err?simulationFailureReason(simulated.value.err):!after?'accounts_omitted':'account_count_mismatch',unitsConsumed:simulated.value.unitsConsumed??null,returnedAccountCount:Array.isArray(after)?after.length:null,expectedAccountCount:writable.length})
        if(simulated.value.err==='BlockhashNotFound')throw Object.assign(Error('The withdrawal estimate expired. Tap Continue for a fresh estimate.'),{status:409})
        throw Object.assign(Error('Pocket could not verify this withdrawal estimate. Tap Continue to get a fresh estimate.'),{status:503})
      }
      const beforeByMint=new Map<string,bigint>(),afterByMint=new Map<string,bigint>()
      for(let index=0;index<writable.length;index++){
        const beforeAccount=before.value[index],afterAccount=after[index]
        if(beforeAccount){const parsed=decodeTokenAccount(beforeAccount.data,beforeAccount.owner.toBase58(),wallet.toBase58());if(parsed)beforeByMint.set(parsed.mint,(beforeByMint.get(parsed.mint)||0n)+parsed.amount)}
        if(afterAccount){const parsed=decodeTokenAccount(simData(afterAccount)!,String(afterAccount.owner),wallet.toBase58());if(parsed)afterByMint.set(parsed.mint,(afterByMint.get(parsed.mint)||0n)+parsed.amount)}
      }
      const cashBefore=beforeByMint.get(cashMint)||0n,cashAfter=afterByMint.get(cashMint)||0n,usdcBefore=beforeByMint.get(usdcMint)||0n,usdcAfter=afterByMint.get(usdcMint)||0n
      if(deposit){
        const destination=after[writable.findIndex(key=>key.equals(destinationAta))]
        const bytes=simData(destination)
        if(!bytes||!destination||destination.owner!==token2022||decodeTokenAccount(bytes,token2022,wallet.toBase58())?.mint!==cashMint)throw Object.assign(Error('World CASH account could not be verified.'),{status:503})
        if(!destinationExists){
          rent=await rpc.getMinimumBalanceForRentExemption(bytes.length,'confirmed')
          if(destination.lamports!==rent)throw Object.assign(Error('World CASH account cost changed.'),{status:409})
        }
      }
      if(!verifiedWorldConversion(input,minimum,deposit?usdcBefore-usdcAfter:cashBefore-cashAfter,deposit?cashAfter-cashBefore:usdcAfter-usdcBefore))throw Object.assign(Error('Cash withdrawal amounts failed verification.'),{status:503})
      const allowedMints=new Set([cashMint,usdcMint])
      const allMints=new Set([...beforeByMint.keys(),...afterByMint.keys()])
      if([...allMints].some(mint=>!allowedMints.has(mint)&&(beforeByMint.get(mint)||0n)!==(afterByMint.get(mint)||0n)))throw Object.assign(Error('Cash withdrawal changes another asset.'),{status:503})
      const walletAfter=after[walletIndex]?.lamports
      if(typeof walletBefore!=='number'||!Number.isSafeInteger(walletBefore)||typeof walletAfter!=='number'||!Number.isSafeInteger(walletAfter)||walletBefore-walletAfter!==fee+rent)throw Object.assign(Error('Solana fee and account cost could not be verified.'),{status:503})
      const quote:CashWithdrawalQuote={deposit,id:randomUUID(),ownerId,walletId:link.circleWalletId,walletAddress:wallet.toBase58(),inputUnits:input.toString(),outputUnits:output.toString(),minimumOutputUnits:minimum.toString(),reviewedTransaction,blockhash:lifetime.value.blockhash,lastValidBlockHeight:lifetime.value.lastValidBlockHeight,feeLamports:fee,fundingLamports:rent,availableSolLamports:walletBefore!,issuedAt:Date.now(),expiresAt:Date.now()+ttl}
      return res.json({ok:true,quote:review(quote),quoteToken:seal(quote)})
    }
    const token=String(req.body.quoteToken||'')
    const q=open(token,ownerId,Date.now(),true)
    if(Boolean(q.deposit)!==deposit)return res.status(409).json({ok:false,error:'Payment direction changed. Start a new review.'})
    if(q.walletId!==link.circleWalletId||q.walletAddress!==link.circleWalletAddress)return res.status(409).json({ok:false,error:'Your Solana wallet changed. Get a fresh estimate.'})
    const idempotencyKey='pocket:world-cash-withdrawal:'+q.id
    let existing=await findCirclePocketAction(ownerId,idempotencyKey,actionName)
    if(action==='cancel'){
      if(existing&&!existing.metadata?.txHash&&!existing.metadata?.signedTransaction){const saved=await recordCirclePocketAction({...existing,status:'cancelled',metadata:{...existing.metadata!,approvalOutcome:'cancelled'}});return res.json({ok:true,status:saved.status})}
      if(existing?.metadata?.txHash)return res.json({ok:true,...await reconcile(rpc,existing,q)})
      return res.json({ok:true,status:'cancelled'})
    }
    const expiredReview=()=>res.status(409).json({ok:false,code:'withdrawal_review_expired',error:'Your withdrawal estimate expired.'})
    if(action==='execute'){
      if(existing?.metadata?.approvalOutcome==='expired'&&!existing.metadata.txHash)return expiredReview()
      if(existing&&['cancelled','not_submitted'].includes(existing.status))return res.status(409).json({ok:false,error:'This withdrawal review is closed. Get a fresh estimate.'})
      if(existing)return res.json({ok:true,status:existing.status,challengeId:existing.metadata?.challengeId,txHash:existing.metadata?.txHash})
      if(Date.now()>=q.expiresAt||!(await rpc.isBlockhashValid(q.blockhash,{commitment:'confirmed'})).value)return expiredReview()

      // Resolve only this owner's unresolved World orders for the same Solana
      // wallet before claiming a cash withdrawal. Unsigned orders are released
      // by the reconciler only after finalized RPC confirms their blockhash is
      // invalid; signed or still-valid orders continue to hold the lock.
      if(await reconcilePendingWorldOrders(ownerId,q.walletAddress))return res.status(409).json({ok:false,error:'Another action from this wallet is still being confirmed. Check Activity before trying again.'})

      // Circle verifies the linked signing wallet and authorizes the exact reviewed bytes.
      const metadata={cashFlow:deposit?'deposit':'withdraw',network:'solana',quoteToken:token,walletAddress:q.walletAddress,inputMint:sourceMint,outputMint:destinationMint,amount:q.inputUnits,amountOut:q.outputUnits,minimumOutputUnits:q.minimumOutputUnits,feeLamports:String(q.feeLamports),fundingLamports:String(q.fundingLamports),intentFingerprint:'world-cash-withdrawal:'+q.walletId}
      const claim=await claimCirclePocketAction({ownerId,idempotencyKey,action:actionName,metadata,dedupe:{metadataKey:'intentFingerprint',metadataValue:metadata.intentFingerprint,statuses:['started','submitted']}})
      if(!claim.claimed)return res.status(409).json({ok:false,error:'A transfer from this wallet is still being checked.'})
      let challenge:Awaited<ReturnType<typeof createCircleNativeSolanaChallenge>>
      try{challenge=await createCircleNativeSolanaChallenge({walletId:q.walletId,walletAddress:q.walletAddress,userToken:String(req.body.circleUserToken||''),rawTransaction:q.reviewedTransaction,purpose:deposit?'swap':'prediction-withdrawal'})}
      catch(reason){await recordCirclePocketAction({ownerId,idempotencyKey,action:actionName,status:'not_submitted',metadata});throw reason}
      if(!challenge.challengeId){await recordCirclePocketAction({ownerId,idempotencyKey,action:actionName,status:'not_submitted',metadata});throw Error('Withdrawal approval is unavailable.')}
      await recordCirclePocketAction({ownerId,idempotencyKey,action:actionName,status:'submitted',resourceId:q.id,metadata:{...metadata,challengeId:challenge.challengeId}})
      return res.json({ok:true,challengeId:challenge.challengeId})
    }
    if(!existing)return res.json({ok:true,status:'not_submitted'})
    if(action==='submit'){
      if(existing.metadata?.approvalOutcome==='expired'&&!existing.metadata.txHash)return expiredReview()

      if(['cancelled','not_submitted'].includes(existing.status))return res.status(409).json({ok:false,error:'This withdrawal review is closed. Get a fresh estimate.'})
      if(!existing.metadata?.challengeId)throw Error('Withdrawal approval is not ready.')
      const signedRaw=String(req.body.signedTransaction||'')
      if(!signedRaw)throw Object.assign(Error('Missing signed withdrawal.'),{status:400})
      const signed=verifyNativeSolanaSwapSignature(q.reviewedTransaction,signedRaw,q.walletAddress)
      const hash=bs58.encode(signed.signatures[0])
      if(existing.metadata.txHash&&existing.metadata.txHash!==hash)throw Error('Withdrawal signature changed.')
      if(existing.metadata?.txHash)return res.json({ok:true,...await reconcile(rpc,existing,q)})
      if(Date.now()>=q.expiresAt||!(await rpc.isBlockhashValid(q.blockhash,{commitment:'confirmed'})).value){
        const saved=await recordCirclePocketAction({...existing,status:'not_submitted',metadata:{...existing.metadata,approvalOutcome:'expired'}})
        if(saved.metadata?.txHash)return res.json({ok:true,...await reconcile(rpc,saved,q)})
        return expiredReview()
      }
      existing=await recordCirclePocketAction({...existing,status:'submitted',metadata:{...existing.metadata,signedTransaction:signedRaw,txHash:hash}})
      try{await rpc.sendRawTransaction(Buffer.from(signedRaw,'base64'),{skipPreflight:false,maxRetries:3})}catch{/* A timeout may still have landed; chain reconciliation below is authoritative. */}
      return res.json({ok:true,...await reconcile(rpc,existing,q)})
    }
    return res.json({ok:true,...await reconcile(rpc,existing,q)})
  }catch(reason){const error=reason as Error&{status?:number};return res.status(error.status||503).json({ok:false,error:req.body?.cashFlow==='deposit'?(error.status?error.message.replace(/withdrawal/gi,'deposit'):'World cash deposit could not be verified.'):error.status?error.message:'Cash withdrawal could not be verified. Try again shortly.'})}
}

async function reconcile(rpc:Connection,record:import('../circle-pocket-action-journal.js').CirclePocketActionRecord,q:CashWithdrawalQuote){
  if(['completed','failed','not_submitted','cancelled'].includes(record.status))return {status:record.status,txHash:record.metadata?.txHash,amountOut:record.metadata?.amountOut}
  const hash=record.metadata?.txHash,raw=record.metadata?.signedTransaction
  if(!hash||!raw){
    if(Date.now()>q.expiresAt+60_000){const saved=await recordCirclePocketAction({...record,status:'not_submitted',metadata:{...record.metadata,approvalOutcome:'expired'}});return {status:saved.status}}
    return {status:'awaiting_approval',challengeId:record.metadata?.challengeId}
  }
  const tx=verifyNativeSolanaSwapSignature(q.reviewedTransaction,raw,q.walletAddress)
  if(bs58.encode(tx.signatures[0])!==hash)throw Error('Withdrawal signature mismatch.')
  let statusRpc=rpc,status:Awaited<ReturnType<Connection['getSignatureStatuses']>>['value'][number]|null=null,statusLookupSucceeded=false
  try{status=(await rpc.getSignatureStatuses([hash],{searchTransactionHistory:true})).value[0]??null;statusLookupSucceeded=true}catch{}
  if(!status){
    try{publicStatusRpc??=new Connection('https://api.mainnet-beta.solana.com','confirmed');statusRpc=publicStatusRpc;status=(await statusRpc.getSignatureStatuses([hash],{searchTransactionHistory:true})).value[0]??null;statusLookupSucceeded=true}catch{}
  }
  if(status?.err){const saved=await recordCirclePocketAction({...record,status:'failed'});return {status:saved.status,txHash:hash}}
  if(status?.confirmationStatus==='confirmed'||status?.confirmationStatus==='finalized'){
    const receipt=await statusRpc.getTransaction(hash,{commitment:'confirmed',maxSupportedTransactionVersion:0}).catch(()=>null)||await (statusRpc===rpc?publicStatusRpc?.getTransaction(hash,{commitment:'confirmed',maxSupportedTransactionVersion:0}).catch(()=>null):rpc.getTransaction(hash,{commitment:'confirmed',maxSupportedTransactionVersion:0}).catch(()=>null))
    if(!receipt?.meta) return {status:'pending',txHash:hash}
    const owned=(rows:typeof receipt.meta.preTokenBalances,mint:string)=>{if(!rows)return 0n;return rows.filter(row=>row.mint===mint&&row.owner===q.walletAddress).reduce((sum,row)=>sum+BigInt(row.uiTokenAmount.amount),0n)}
    const fromMint=q.deposit?usdcMint:cashMint,toMint=q.deposit?cashMint:usdcMint
    const cashSpent=owned(receipt.meta.preTokenBalances,fromMint)-owned(receipt.meta.postTokenBalances,fromMint)
    const received=owned(receipt.meta.postTokenBalances,toMint)-owned(receipt.meta.preTokenBalances,toMint)
    if(!verifiedWorldConversion(BigInt(q.inputUnits),BigInt(q.minimumOutputUnits),cashSpent,received)){const saved=await recordCirclePocketAction({...record,status:'failed'});return {status:saved.status,txHash:hash}}
    const saved=await recordCirclePocketAction({...record,status:'completed',metadata:{...record.metadata,amountOut:received.toString()}})
    return {status:saved.status,txHash:hash,amountOut:received.toString()}
  }
  let height=await rpc.getBlockHeight('confirmed').catch(()=>-1)
  if(height<=q.lastValidBlockHeight)height=await (publicStatusRpc??=new Connection('https://api.mainnet-beta.solana.com','confirmed')).getBlockHeight('confirmed').catch(()=>-1)
  if(statusLookupSucceeded&&height>q.lastValidBlockHeight&&Date.now()-record.updatedAt>60_000){const saved=await recordCirclePocketAction({...record,status:'not_submitted',metadata:{...record.metadata,approvalOutcome:'signature_not_found_after_blockhash_expiry'}});return {status:saved.status,txHash:hash}}
  return {status:'pending',txHash:hash}
}

export async function reconcileWorldCashWithdrawalRecord(record:import('../circle-pocket-action-journal.js').CirclePocketActionRecord){
  if(record.action!==actionName||!record.metadata?.quoteToken)throw Error('Invalid World cash withdrawal record.')
  const q=open(record.metadata.quoteToken,record.ownerId,Date.now(),true)
  if(q.walletAddress!==record.metadata.walletAddress||q.id!==record.resourceId)throw Error('World cash withdrawal reference mismatch.')
  const rpc=new Connection(getRpc(),'confirmed')
  await assertMainnet(rpc)
  return reconcile(rpc,record,q)
}
