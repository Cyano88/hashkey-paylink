import { useCallback, useEffect, useRef, useState } from 'react'
import { parseUnits, formatUnits, type Address } from 'viem'
import { readCirclePaymentFeeQuote, type CirclePaymentFeeQuote } from '../../lib/circleEvmEmailWallet'
import { readSolanaPaymentQuote, sendQuotedSolanaPayment, readSolanaRelayStatus } from '../../lib/solanaPaymentFees'
import { reconcileCircleSolanaTransfer, sendCircleSolanaTransfer } from '../../lib/circleSolanaEmailWallet'
import { executePocketEvmTransfer } from '../api/pocketEvmTransferClient'
import { sendFailureHint, claimSendAttempt, releaseSendAttempt, readSendAttempts, saveSendAttempt, updateSendAttempt, migrateLegacySends, POCKET_SENDS_UPDATED, sendOwner, type PocketSendAttempt } from '../lib/pocketSendAttempts'
import { registerPocketPaymentPreparer } from '../lib/pocketPaymentApproval'
import type { PocketNetwork } from '../lib/pocketSchemas'
import type { CirclePocketWallet } from '../models/pocketWallet'
import type { PocketSolanaEmailSession } from './usePocketWalletController'
import { reconcileCircleEvmEmailWithdraw, resumeCircleEvmEmailWithdraw, type CircleEvmEmailSession } from '../../lib/circleEvmEmailWallet'
import { validatePocketWithdrawal } from './pocketWithdrawalValidation'

function sendError(reason: unknown, asset: 'USDC' | 'USDT' = 'USDC') {
  const message = reason instanceof Error ? reason.message : 'Could not prepare this transfer.'
  return /transfer amount exceeds balance|insufficient.*funds|insufficient usd[ct]/i.test(message)
    ? `Insufficient ${asset} to cover the amount and fees. Try a lower amount.` : message
}

export default function usePocketWithdrawalController({
  owner,
  asset = 'USDC',
  network,
  networkLabel,
  wallet,
  balance,
  resetKey,
  operationContext = 'send',
  chargeFees = false,
  allowLegacyOperation = false,
  ensureWallet,
  getEvmSession,
  getSolanaSession,
  getAccessToken,
  refreshBalances,
  clearExternalError,
  onActivity,
  onTracked,
}: {
  owner: string
  asset?: 'USDC' | 'USDT'
  network: PocketNetwork
  networkLabel: string
  wallet?: CirclePocketWallet
  balance: number
  resetKey: string
  restoreOperations?: boolean
  operationContext?: string
  chargeFees?: boolean
  allowLegacyOperation?: boolean
  ensureWallet: (network: PocketNetwork) => Promise<CirclePocketWallet | null>
  getEvmSession: (network: Exclude<PocketNetwork, 'solana'>, walletAddress: string) => Promise<CircleEvmEmailSession>
  getSolanaSession: (walletAddress: string) => Promise<PocketSolanaEmailSession>
  getAccessToken: () => Promise<string | null>
  refreshBalances: () => Promise<void>
  clearExternalError: () => void
  onTracked?: () => void
  onActivity: (message: string) => void
}) {
  const [feeQuote, setFeeQuote] = useState<CirclePaymentFeeQuote | null>(null)
  const [address, setAddress] = useState('')
  const [amount, setAmount] = useState('')
  const [pending, setPending] = useState(false)
  const [notice, setNotice] = useState('')
  const [status, setStatus] = useState<'idle' | 'pending' | 'submitted' | 'successful'>('idle')
  const [blockedReference,setBlockedReference]=useState('')
  const [submissionReference, setSubmissionReference] = useState('')
  const [txHash, setTxHash] = useState('')
  const [error, setError] = useState('')
  useEffect(() => { setFeeQuote(null);setBlockedReference('') }, [asset, network, address, amount, chargeFees])
  const feePreview = feeQuote ? { platform: formatUnits(BigInt(feeQuote.quote.platformFeeUnits), 6), network: formatUnits(BigInt(feeQuote.quote.networkFeeUnits), 6), total: formatUnits(BigInt(feeQuote.quote.totalUnits), 6) } : null
  const acceptedFeeToken = () => {
    if (!chargeFees) return undefined
    const q = feeQuote?.quote
    const normalize = (value: string) => network === 'solana' ? value : value.toLowerCase()
    if (!q || q.purpose !== 'wallet-send' || q.platformFeeUnits !== '0' || (q.asset ?? 'USDC') !== asset || q.chain !== network || q.amountUnits !== parseUnits(amount, 6).toString() || normalize(q.recipient) !== normalize(address) || !wallet?.address || normalize(q.walletAddress) !== normalize(wallet.address) || q.expiresAt <= Date.now() + 15000) throw new Error('Review the refreshed fees before confirming.')
    if (BigInt(Math.floor(balance * 1e6)) < BigInt(q.totalUnits)) throw new Error(`Insufficient ${asset} to cover the amount and fees. Try a lower amount.`)
    return feeQuote!.token
  }
  const currentScope = useRef(''); currentScope.current = sendOwner(owner) + ':' + asset + ':' + resetKey
  const mounted=useRef(true)
  useEffect(()=>{mounted.current=true;return()=>{mounted.current=false}},[])
  const preparationScope = useRef('')
  preparationScope.current = JSON.stringify([currentScope.current, address, amount, wallet?.address, balance, chargeFees])
  const operationId = useRef('')
  const running = useRef(false)
  const reset = useCallback(() => { setBlockedReference('');operationId.current=''; setFeeQuote(null);setAmount('');setAddress('');setError('');setNotice('');setTxHash('');setSubmissionReference('');setStatus('idle');setPending(false) }, [])
  useEffect(() => { reset() }, [asset, resetKey, owner, reset])
  useEffect(() => {
    if (!owner || !wallet?.address) return
    try { migrateLegacySends(owner,{[network]:wallet}) } catch (e) { setError(sendError(e, asset)) }
  }, [owner,network,wallet?.address])
  useEffect(() => {
    const sync = () => {
      if(!operationId.current)return
      const saved=readSendAttempts(owner).find(r=>r.idempotencyKey===operationId.current)
      if(saved?.state==='confirmed'){setTxHash(saved.txHash);setStatus('successful');setPending(false);setError('')}
      else if(saved?.state==='failed'){setTxHash(saved.txHash);setStatus('idle');setPending(false);setError(saved.error||'Transfer failed.')}
    }
    window.addEventListener(POCKET_SENDS_UPDATED,sync)
    return()=>window.removeEventListener(POCKET_SENDS_UPDATED,sync)
  },[owner])

  const setMax = useCallback(() => {
    if (balance > 0) {
      operationId.current=''
      setFeeQuote(null)
      setError('')
      setAmount(String(Math.floor(balance * 1e6) / 1e6))
      setNotice('')
      setTxHash('')
      setStatus('idle')
    }
  }, [balance])

  const updateAddress = useCallback((value: string) => {
    setFeeQuote(null)
    setError('')
    setAddress(value)
    if (!pending) {
      operationId.current=''
      setNotice('')
      setTxHash('')
      setStatus('idle')
    }
  }, [pending])

  const updateAmount = useCallback((value: string) => {
    setFeeQuote(null)
    setError('')
    setAmount(value)
    if (!pending) {
      operationId.current=''
      setNotice('')
      setTxHash('')
      setStatus('idle')
    }
  }, [pending])

  const matchingAttempt=useCallback((source:string,recipient:string)=>{
    const normalize=(value:string)=>network==='solana'?value:value.toLowerCase()
    return readSendAttempts(owner).find(r=>!['confirmed','failed'].includes(r.state)&&r.network===network&&(r.asset??'USDC')===asset&&normalize(r.sourceAddress)===normalize(source)&&normalize(r.recipient)===normalize(recipient)&&parseUnits(r.amount,6)===parseUnits(amount,6)&&(r.context===operationContext||(allowLegacyOperation&&r.context==='send')))
  },[owner,network,asset,amount,operationContext,allowLegacyOperation])

  const prepare = useCallback(async (options?: { walletOverride?: CirclePocketWallet }) => {
    const scope = preparationScope.current
    const isCurrent = () => mounted.current && preparationScope.current === scope
    clearExternalError()
    setError('')
    try {
      const {recipient}=validatePocketWithdrawal({ asset, network, address, amount, balance })
      const selectedWallet = options?.walletOverride ?? wallet ?? await ensureWallet(network)
      if (!selectedWallet) throw new Error('Circle wallet setup was cancelled.')
      if (chargeFees && operationContext==='send') {
        if(!isCurrent()) throw Error('SEND_PREPARATION_CHANGED')
        const prior=matchingAttempt(selectedWallet.address,recipient)
        setBlockedReference(prior ? 'send:'+prior.idempotencyKey : '')
        if(prior)throw Error('This transfer is already being checked. No new payment was started.')
      }
      if (network === 'solana') await getSolanaSession(selectedWallet.address)
      else await getEvmSession(network, selectedWallet.address)
      if (chargeFees) {
        if (!feeQuote || feeQuote.quote.expiresAt <= Date.now() + 15000) {
          const next = network === 'solana'
            ? await readSolanaPaymentQuote(selectedWallet.address, address, amount, asset, 'wallet-send')
            : await readCirclePaymentFeeQuote({ asset, session: await getEvmSession(network, selectedWallet.address), recipient: address, amount, feeMode: 'gross', purpose: 'wallet-send' })
          if (!isCurrent()) throw new Error('SEND_PREPARATION_CHANGED')
          setFeeQuote(next)
          if (BigInt(Math.floor(balance * 1e6)) < BigInt(next.quote.totalUnits)) throw new Error(`Insufficient ${asset} to cover the amount and fees. Try a lower amount.`)
          throw new Error('FEE_REVIEW_REQUIRED')
        }
        acceptedFeeToken()
      }
    } catch (reason) {
      if (isCurrent()) setError(reason instanceof Error && reason.message === 'FEE_REVIEW_REQUIRED' ? '' : sendError(reason, asset))
      throw reason
    }
  }, [asset, address, amount, balance, chargeFees, operationContext, matchingAttempt, feeQuote, clearExternalError, ensureWallet, getEvmSession, getSolanaSession, network, wallet])

  useEffect(() => registerPocketPaymentPreparer(prepare), [prepare])

  const withdraw = useCallback(async (options?: { balanceOverride?: number; walletOverride?: CirclePocketWallet; preserveForm?: boolean }) => {
    if(running.current)return false
    running.current=true
    const scope=currentScope.current
    const visible=()=>mounted.current&&currentScope.current===scope&&(!operation||operationId.current===operation.idempotencyKey)
    let operation:PocketSendAttempt|undefined
    let submissionStarted=false
    let claimed=false
    let recoveredAttempt=false
    const publish=(patch:Partial<PocketSendAttempt>)=>{
      if(!operation)return
      operation=updateSendAttempt(owner,operation.idempotencyKey,patch)||operation
    }
    try {
      clearExternalError();setError('');setNotice('');setTxHash('');setSubmissionReference('');setStatus('pending');setPending(true)
      const recipient=validatePocketWithdrawal({asset,network,address,amount,balance:options?.balanceOverride??balance}).recipient
      const selectedWallet=options?.walletOverride??wallet??await ensureWallet(network)
      if(!selectedWallet)throw Error('Circle wallet setup was cancelled.')
      if(!visible())return false
      migrateLegacySends(owner,{[network]:selectedWallet})
      const normalize=(value:string)=>network==='solana'?value:value.toLowerCase()
      const fingerprint=[asset,network,normalize(selectedWallet.address),normalize(recipient),parseUnits(amount,6).toString()].join(':')
      const existing=matchingAttempt(selectedWallet.address,recipient)
      if(existing&&operationContext==='send'){
        setBlockedReference('send:'+existing.idempotencyKey)
        setError('This transfer is already being checked. No new payment was started.')
        setStatus('idle')
        onActivity('Transfer awaiting confirmation')
        return false
      }
      recoveredAttempt=Boolean(existing)
      operation=existing??{owner:sendOwner(owner),idempotencyKey:crypto.randomUUID(),fingerprint,asset,context:operationContext,network,sourceAddress:selectedWallet.address,recipient,amount:amount.trim(),state:'preparing',challengeId:'',transactionId:'',txHash:'',createdAt:Date.now(),updatedAt:Date.now()}
      operationId.current=operation.idempotencyKey
      claimed=claimSendAttempt(owner,operation.idempotencyKey)
      if(!claimed){setStatus('submitted');setSubmissionReference(operation.challengeId||operation.idempotencyKey);return false}
      saveSendAttempt(operation)
      const stopIfLeft=()=>{
        if(visible())return false
        if(!recoveredAttempt && operationContext==='send' && !submissionStarted){
          publish({state:'failed',error:'Transfer cancelled before approval.'})
        }
        return true
      }
      const accessToken=await getAccessToken()
      if(stopIfLeft())return false
      if(!accessToken)throw Error('Sign in again to continue.')
      const onChallenge=(ids:{challengeId:string;transactionId:string})=>{publish({...ids,state:'submitted'});if(visible())setSubmissionReference(ids.challengeId)}
      const onAccepted=(ids:{challengeId:string;transactionId:string})=>publish({...ids,state:'accepted'})
      let result:{state:'confirmed'|'submitted';txHash:string|null}
      if(network==='solana'){
        const session=await getSolanaSession(selectedWallet.address)
        if(stopIfLeft())return false
        if(existing?.challengeId?.startsWith('relay:')) {
          const hash=existing.challengeId.slice('relay:'.length)
          const confirmed=await readSolanaRelayStatus(hash,accessToken,undefined,session.wallet.address)
          result={state:confirmed?'confirmed':'submitted',txHash:hash}
        }
        else if(existing?.challengeId)result=await reconcileCircleSolanaTransfer({accessToken,session,challengeId:existing.challengeId,transactionId:existing.transactionId,timeoutMs:30_000})
        else {
          const feeQuoteToken=acceptedFeeToken();saveSendAttempt(operation)
          // Quoted Solana sends sign locally. The callback persists the relay
          // signature before the first broadcast. Direct Circle sends differ.
          submissionStarted=!chargeFees
          result=chargeFees?await sendQuotedSolanaPayment({asset,session,recipient,amount:amount.trim(),feeQuoteToken:feeQuoteToken!,accessToken,onChallenge:ids=>{onChallenge(ids);submissionStarted=true}}):await sendCircleSolanaTransfer({asset,session,recipient,amount:amount.trim(),idempotencyKey:operation.idempotencyKey,onChallenge,onAccepted})
        }
      }else{
        const session=await getEvmSession(network,selectedWallet.address)
        if(stopIfLeft())return false
        if(existing?.challengeId)result=await resumeCircleEvmEmailWithdraw({session,challengeId:existing.challengeId,transactionId:existing.transactionId,timeoutMs:30_000})
        else{
          const feeQuoteToken=acceptedFeeToken();saveSendAttempt(operation);submissionStarted=true
          const transfer=await executePocketEvmTransfer({asset,session,linkedWalletAddress:selectedWallet.address,feeQuoteToken,recipient:recipient as Address,amount,idempotencyKey:operation.idempotencyKey,onChallenge,onAccepted,confirm:true})
          result={state:transfer.status,txHash:transfer.txHash||''}
        }
      }
      publish({state:result.state==='confirmed'?'confirmed':'submitted',txHash:result.txHash||operation.txHash})
      if(operation.state==='failed'){if(visible()){setStatus('idle');setError(operation.error||'Transfer failed.')}return false}
      const confirmed=operation.state==='confirmed'
      if(visible()){
        setTxHash(operation.txHash);setStatus(confirmed?'successful':'submitted');setPending(false)
        if(!options?.preserveForm){setAmount('');setAddress('')}
        onActivity(confirmed?'Transfer confirmed':'Transfer awaiting confirmation')
        void refreshBalances().catch(()=>undefined)
      }
      if(!confirmed&&operationContext==='send')onTracked?.()
      return confirmed||Boolean(operation.txHash)||operation.state==='accepted'
    }catch(reason){
      const failure=reason as {terminalFailure?:boolean;submissionRejected?:boolean;txHash?:string;code?:number}
      const rejectedBeforeChallenge=failure?.submissionRejected===true&&!recoveredAttempt&&!operation?.challengeId&&!operation?.transactionId&&!operation?.txHash
      const terminal=rejectedBeforeChallenge||failure?.terminalFailure===true||(!recoveredAttempt&&(failure?.code===4001||/reverted on-chain|user (rejected|cancelled)|user denied/i.test(sendError(reason, asset))))
      const unknown=Boolean(operation&&(recoveredAttempt||submissionStarted||operation.challengeId||operation.state==='accepted'||operation.txHash))&&!terminal
      const message=sendError(reason, asset)
      const directFailure=operation && operationContext==='send' && chargeFees && !unknown && !operation.challengeId && !operation.transactionId && !operation.txHash && !/wallet session needs to be reconnected/i.test(message)
      const failureText=directFailure ? sendFailureHint(message) : message
      if(visible()&&directFailure)setFeeQuote(null)
      if(operation)publish({state:unknown?(operation.challengeId?'submitted':'preparing'):'failed',error:failureText,...(failure?.txHash?{txHash:failure.txHash}:{})})
      if(operation?.state==='confirmed'){if(visible()){setTxHash(operation.txHash);setStatus('successful');setError('')}return true}
      if(operation?.state==='failed'){if(visible()){setTxHash(operation.txHash);setStatus('idle');setError(operation.error||'Transfer failed.')}return false}
      if(unknown&&visible()&&operationContext==='send'){onActivity('Transfer awaiting confirmation');onTracked?.()}
      if(visible()){setStatus(unknown?'submitted':'idle');setError(unknown?'':failureText);if(failure?.txHash)setTxHash(failure.txHash);if(/quote|fees changed/i.test(sendError(reason, asset)))setFeeQuote(null)}
      return false
    }finally{if(claimed&&operation)releaseSendAttempt(owner,operation.idempotencyKey);running.current=false;if(visible())setPending(false)}
  },[asset,owner,address,matchingAttempt,allowLegacyOperation,amount,balance,chargeFees,feeQuote,getAccessToken,clearExternalError,ensureWallet,getEvmSession,getSolanaSession,network,onActivity,onTracked,operationContext,refreshBalances,wallet])

  return {
    blockedReference,
    recheckFunding: async () => { await refreshBalances(); setFeeQuote(null); setError('') },
    reset,
    reference: txHash || submissionReference,
    feePreview,
    address,
    setAddress: updateAddress,
    amount,
    setAmount: updateAmount,
    pending,
    notice,
    status,
    txHash,
    error,
    setMax,
    prepare,
    withdraw,
  }
}
