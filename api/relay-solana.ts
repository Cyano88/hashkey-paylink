import {checkoutSolanaTransfers,checkoutFeeBps,type CheckoutRouting} from '../src/lib/platformFees.js'
import {assertMerchantFeeBinding,rememberMerchantFeeQuote} from './merchant-checkout-fees.js'
import {assertSolanaSponsorshipRunning} from './emergency-pause.js'
import {POCKET_USDT_ASSETS} from '../src/pocket/lib/pocketUsdtAssets.js'
import {baseStablecoin} from '../src/lib/baseStablecoins.js'
import { checkoutRouting, createPaymentFeeQuote, verifyPaymentFeeQuote } from './payment-fee-quotes.js'
import { readNativeUsdcRate } from './payment-network-fees.js'
import {solanaReimbursementUnits,checkSolanaRelayerBalance} from './pocket/solana-relayer-fees.js'
/**
 * Solana gasless USDC relay.
 *
 * The build/relay transaction endpoints may support current signed-wallet
 * flows. The vault/sweep endpoints documented below are LEGACY / INACTIVE
 * manual-address checkout infrastructure retained only for a possible future
 * demand-led rollout. Do not expose those endpoints in Pocket or checkout.
 *
 * POST /api/solana-build-tx  — server builds a transaction with the relayer
 *                              as fee payer, partially signs it, and returns
 *                              the serialised bytes for the client to sign.
 *
 * POST /api/solana-relay     — receives the fully-signed transaction from the
 *                              client and submits it to the Solana network.
 *
 * GET  /api/solana-vault     — returns the deterministic temp ATA for a given
 *                              linkId (Send-via-Address flow).
 *
 * POST /api/solana-sweep     — checks temp ATA balance and sweeps to recipient
 *                              when USDC has arrived.
 *
 * Env vars required:
 *   SOLANA_RPC_URL                — RPC endpoint (defaults to mainnet public node)
 *   RELAYER_PRIVATE_KEY_SOLANA    — base64 OR JSON-array encoded 64-byte keypair
 *   SOLANA_TREASURY               — recipient Solana address for the 0.25% fee
 *                                   (optional — fee skipped if not set)
 *   SOLANA_GAS_RECOVERY_USDC      — optional USDC recovery amount routed to
 *                                   SOLANA_TREASURY to offset sponsored SOL
 *                                   fees/rent. Defaults to 0.01 USDC.
 *   SOLANA_ATA_RECOVERY_USDC      — optional extra USDC recovery when the
 *                                   relayer must create the recipient USDC
 *                                   ATA. Defaults to 0.40 USDC.
 *   SOLANA_MIN_RECIPIENT_USDC     — minimum recipient payout after fees and
 *                                   recovery. Defaults to 0.10 USDC.
 */

import type { Request, Response } from 'express'
import {
  Connection, Keypair, PublicKey, Transaction,
} from '@solana/web3.js'
import {
  getAssociatedTokenAddress,
  createAssociatedTokenAccountInstruction,
  createTransferCheckedInstruction,
  createCloseTokenAccountInstruction,
  readTokenAccountAmount,
} from './solana-token.js'
import crypto from 'crypto'
import bs58   from 'bs58'

// ── Constants ─────────────────────────────────────────────────────────────────
const USDC_MINT     = new PublicKey('EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v')
const USDC_DECIMALS = 6
import { PLATFORM_FEE_BPS } from '../src/lib/platformFees.js'
const DEFAULT_GAS_RECOVERY_RAW = 10_000n // 0.01 USDC
const DEFAULT_ATA_RECOVERY_RAW = 400_000n // 0.40 USDC
const DEFAULT_MIN_RECIPIENT_RAW = 100_000n // 0.10 USDC

// ── Helpers ───────────────────────────────────────────────────────────────────

export function getRpc(): string {
  const rpcUrl = process.env.SOLANA_RPC_URL?.trim()
  if (!rpcUrl) throw new Error('SOLANA_RPC_URL not configured')
  return rpcUrl
}

export function loadRelayer(): Keypair {
  const raw = process.env.RELAYER_PRIVATE_KEY_SOLANA
  if (!raw) throw new Error('RELAYER_PRIVATE_KEY_SOLANA not configured')
  // Accept three formats:
  //   JSON array  — [1,2,3,...,64]     (Solana CLI / solana-keygen output)
  //   Base64      — 88-char string      (manual export)
  //   Base58      — Phantom "Export Private Key" output
  try { return Keypair.fromSecretKey(new Uint8Array(JSON.parse(raw) as number[])) } catch { /* not JSON */ }
  try { return Keypair.fromSecretKey(bs58.decode(raw)) }                           catch { /* not base58 */ }
  return Keypair.fromSecretKey(Buffer.from(raw, 'base64'))
}

export function parseSolanaAddress(label: string, value?: string): PublicKey {
  const normalized = value?.trim()
  if (!normalized) throw new Error(`${label} is required`)
  try {
    return new PublicKey(normalized)
  } catch {
    throw new Error(`${label} is not a valid Solana address`)
  }
}

function getSolanaTreasury(feeRaw: bigint): PublicKey | null {
  if (feeRaw === 0n) return null
  return parseSolanaAddress('Solana treasury address', process.env.SOLANA_TREASURY)
}

function parseOptionalUsdcAmount(value: string | undefined, fallback: bigint): bigint {
  if (!value || !value.trim()) return fallback
  try {
    return parseUsdcAmount(value)
  } catch {
    return fallback
  }
}

function getGasRecoveryRaw(totalRaw: bigint, feeRaw: bigint, createsRecipientAta: boolean, grossFees = false): bigint {
  const baseRecovery = parseOptionalUsdcAmount(process.env.SOLANA_GAS_RECOVERY_USDC, DEFAULT_GAS_RECOVERY_RAW)
  const ataRecovery = createsRecipientAta
    ? parseOptionalUsdcAmount(process.env.SOLANA_ATA_RECOVERY_USDC, DEFAULT_ATA_RECOVERY_RAW)
    : 0n
  const configured = baseRecovery + ataRecovery
  if (configured <= 0n) return 0n
  if (grossFees) return configured

  const minRecipient = parseOptionalUsdcAmount(process.env.SOLANA_MIN_RECIPIENT_USDC, DEFAULT_MIN_RECIPIENT_RAW)
  const maxRecoverable = totalRaw - feeRaw - minRecipient
  if (maxRecoverable < configured) {
    if (createsRecipientAta) {
      const minimumTotal = ceilDiv((configured + minRecipient) * 10_000n, 10_000n - BigInt(PLATFORM_FEE_BPS))
      throw new Error(
        `First-time Solana recipient payments require at least ${formatUsdc(minimumTotal)} USDC to cover sponsored token-account setup.`,
      )
    }
    return maxRecoverable > 0n ? maxRecoverable : 0n
  }
  return configured
}

function ceilDiv(numerator: bigint, denominator: bigint): bigint {
  return (numerator + denominator - 1n) / denominator
}

function formatUsdc(raw: bigint): string {
  const whole = raw / 1_000_000n
  const fraction = (raw % 1_000_000n).toString().padStart(6, '0').replace(/0+$/, '')
  return fraction ? `${whole}.${fraction}` : whole.toString()
}

function decodeSignedTransaction(tx: string): Buffer {
  const normalized = tx.trim()
  if (normalized.length > 16_384) throw new Error('Signed Solana transaction is too large')
  try {
    const bytes = Buffer.from(normalized, 'base64')
    Transaction.from(bytes)
    return bytes
  } catch { /* try base58 below */ }

  try {
    const bytes = Buffer.from(bs58.decode(normalized))
    Transaction.from(bytes)
    return bytes
  } catch {
    throw new Error('Signed Solana transaction is not valid')
  }
}

export function validatePocketSignedSolanaTransaction(input: { tx: string; requiredSigner: string }) {
  let relayer: Keypair
  try { relayer = loadRelayer() }
  catch { throw Object.assign(new Error('Solana relay not configured'), { status: 503 }) }
  const txBytes = decodeSignedTransaction(input.tx)
  const transaction = Transaction.from(txBytes)
  const requiredSigner = parseSolanaAddress('Linked wallet address', input.requiredSigner)
  if (requiredSigner.equals(relayer.publicKey)) throw new Error('Relayer cannot authorize a customer transfer')
  if (!transaction.recentBlockhash) throw new Error('Signed Solana transaction is missing a blockhash')
  if (!transaction.feePayer?.equals(relayer.publicKey)) {
    throw new Error('Signed Solana transaction has an invalid fee payer')
  }
  if (!transaction.verifySignatures(true)) {
    throw new Error('Signed Solana transaction signatures are invalid')
  }
  const linkedWalletApproved = transaction.signatures.some(item => (
    item.publicKey.equals(requiredSigner) && Boolean(item.signature)
  ))
  if (!linkedWalletApproved) {
    throw new Error('Signed Solana transaction was not approved by the linked wallet')
  }
}

async function hasLanded(connection: Connection, signature: string): Promise<boolean> {
  const status = await connection.getSignatureStatus(signature, { searchTransactionHistory: true })
  const value = status.value
  if (!value) return false
  if (value.err) throw new Error(`Solana transaction failed: ${JSON.stringify(value.err)}`)
  return value.confirmationStatus === 'processed'
    || value.confirmationStatus === 'confirmed'
    || value.confirmationStatus === 'finalized'
}

/** Deterministically derive a vault keypair from a linkId + recipient pair. */
function deriveVaultKeypair(linkId: string, recipient: string): Keypair {
  const seed = crypto.createHash('sha256')
    .update(`hashpaylink_sol_vault_v2_${linkId}_${recipient}`)
    .digest()
  return Keypair.fromSeed(seed)
}

function parseUsdcAmount(amount: string): bigint {
  const normalized = amount.trim()
  const match = normalized.match(/^(\d+)(?:\.(\d{0,6})?)?$/)
  if (!match) throw new Error('Amount must be a positive USDC value with up to 6 decimals')
  const whole = BigInt(match[1])
  const fraction = BigInt((match[2] ?? '').padEnd(USDC_DECIMALS, '0'))
  const value = whole * 10n ** BigInt(USDC_DECIMALS) + fraction
  if (value <= 0n) throw new Error('Amount must be greater than zero')
  return value
}

/** Create the ATA for a wallet if it doesn't already exist, returns the ATA pubkey */
async function ensureATA(
  connection: Connection,
  tx: Transaction,
  mint: PublicKey,
  owner: PublicKey,
  payer: PublicKey,
): Promise<{ ata: PublicKey; created: boolean }> {
  const ata = await getAssociatedTokenAddress(mint, owner, true)
  const amount = await readTokenAccountAmount(connection, ata)
  if (amount === null) {
    tx.add(createAssociatedTokenAccountInstruction(payer, ata, owner, mint))
    return { ata, created: true }
  }
  return { ata, created: false }
}

// ── POST /api/solana-build-tx ─────────────────────────────────────────────────
export async function buildSolanaTx(req: Request, res: Response): Promise<void> {
  // HTTP callers cannot opt out of reimbursement. The authenticated Pocket
  // adapter has a separate in-process entry point; no header/body flag grants it.
  if (req.body?.mode === 'withdraw') {
    res.status(403).json({ ok: false, error: 'Use the authenticated Pocket withdrawal flow.' })
    return
  }
  return buildSolanaTransaction(req, res)
}

/** Internal only: caller must authenticate and resolve the user's linked wallet. */
export async function buildPocketSolanaWithdrawal(req: Request, res: Response): Promise<void> {
  return buildSolanaTransaction(req, res)
}

async function buildSolanaTransaction(req: Request, res: Response): Promise<void> {
  const { from, to, amount, mode, quoteOnly, feeQuoteToken, checkoutId, feeMode } = req.body as { checkoutId?:string;feeMode?:'net'|'gross'; from?: string; to?: string; amount?: string; mode?: string; quoteOnly?: boolean; feeQuoteToken?: string }

  if (!from || !to || !amount) {
    res.status(400).json({ ok: false, error: 'Missing from / to / amount' })
    return
  }

  let relayer: Keypair
  try { relayer = loadRelayer() }
  catch { res.status(503).json({ ok: false, error: 'Solana relay not configured' }); return }

  try {
    const fromPubkey = parseSolanaAddress('Sender address', from)
    // Sponsorship must never authorize spending the sponsor's own tokens.
    if (fromPubkey.equals(relayer.publicKey)) {
      res.status(403).json({ ok: false, error: 'Relayer cannot be the transfer sender' }); return
    }
    const asset = baseStablecoin(req.body.asset)
    if (asset === 'USDT' && mode === 'withdraw') throw new Error('USDT sends require a payment fee quote.')
    const mint = asset === 'USDT' ? new PublicKey(POCKET_USDT_ASSETS.solana.address) : USDC_MINT
    const connection = new Connection(getRpc(), 'confirmed')

    const toPubkey   = parseSolanaAddress('Recipient address', to)

    const totalRaw       = parseUsdcAmount(amount)
    const { blockhash, lastValidBlockHeight } = await connection.getLatestBlockhash()
    const tx = new Transaction({ feePayer: relayer.publicKey, recentBlockhash: blockhash })

    // Ensure sender ATA exists (if it doesn't, payment will fail — sender must have USDC)
    const fromATA = await getAssociatedTokenAddress(mint, fromPubkey)
    const fromAmount = await readTokenAccountAmount(connection, fromATA)
    if (!quoteOnly && (fromAmount === null || fromAmount < totalRaw)) {
      throw new Error(`Sender has insufficient Solana ${asset} for this payment`)
    }
    // Ensure recipient ATA exists (relayer creates it if needed, covers rent)
    const { ata: toATA, created: createsRecipientAta } = await ensureATA(connection, tx, mint, toPubkey, relayer.publicKey)

    const isWithdraw = mode === 'withdraw'
    const binding = { checkoutId, purpose: mode === 'send' ? 'wallet-send' as const : 'payment' as const, asset, chain: 'solana', walletId: fromPubkey.toBase58(), walletAddress: fromPubkey.toBase58(), recipient: toPubkey.toBase58(), amountUnits: totalRaw.toString(), mode: feeMode==='net'?'net' as const:'gross' as const }
    let qrOwner:string|undefined
    let accepted:ReturnType<typeof verifyPaymentFeeQuote>|undefined
    if(!isWithdraw&&!quoteOnly){try{accepted=verifyPaymentFeeQuote(feeQuoteToken||'',binding)}catch(error){res.status(409).json({ok:false,error:(error as Error).message});return}}
    const merchant=!isWithdraw&&await assertMerchantFeeBinding(binding)
    const routing:CheckoutRouting=accepted??checkoutRouting(binding,merchant)
    const feeRaw=isWithdraw||mode==='send'?0n:totalRaw*BigInt(checkoutFeeBps(routing))/10000n
    // Include both fee destinations and any ATA rent in the exact network estimate.
    const feeRows=isWithdraw?[]:checkoutSolanaTransfers(routing,feeRaw,1n,getSolanaTreasury(1n)!.toBase58())
    const feeAccounts:Array<{recipient:string;units:bigint;ata:PublicKey;created:boolean}>=[]
    for(const row of feeRows){const owner=new PublicKey(row.recipient);const account=owner.equals(toPubkey)?{ata:toATA,created:false}:await ensureATA(connection,tx,mint,owner,relayer.publicKey);feeAccounts.push({...row,...account})}
    const paymentInstructionIndex=tx.instructions.length
    tx.add(createTransferCheckedInstruction(fromATA,mint,toATA,fromPubkey,totalRaw,USDC_DECIMALS))
    for(const row of feeAccounts)tx.add(createTransferCheckedInstruction(fromATA,mint,row.ata,fromPubkey,row.units,USDC_DECIMALS))
    let gasRecoveryRaw = 0n
    let quote: ReturnType<typeof createPaymentFeeQuote> | undefined
    if (!isWithdraw) {
      const fee = await connection.getFeeForMessage(tx.compileMessage(), 'confirmed')
      if (!Number.isSafeInteger(fee.value) || fee.value === null || fee.value <= 0) throw new Error('Solana network fee quote is unavailable. Try again.')
      const setupCount = Number(createsRecipientAta) + feeAccounts.filter(row=>row.created).length
      const rent = setupCount ? await connection.getMinimumBalanceForRentExemption(165, 'confirmed') : 0
      if (!Number.isSafeInteger(rent) || rent < 0) throw new Error('Solana account setup quote is unavailable.')
      const lamports = BigInt(fee.value) + BigInt(rent) * BigInt(setupCount)
      const rate = await readNativeUsdcRate('solana', fetch, Date.now, asset)
      // lamports (1e9 SOL), rate (1e8 USDC), output USDC base units (1e6).
      gasRecoveryRaw = solanaReimbursementUnits(lamports, rate)
      await checkSolanaRelayerBalance(connection, relayer.publicKey, lamports)
      if (quoteOnly) {
        quote = createPaymentFeeQuote(binding, gasRecoveryRaw,false,Date.now(),undefined,merchant)
        res.json({ ok: true, ...quote, includesAccountSetup: setupCount > 0 })
        return
      }
      if(!accepted)throw Error('Accepted fee quote required.')
      if (accepted.exemption !== 'none' || BigInt(accepted.networkFeeUnits) < gasRecoveryRaw) {
        res.status(409).json({ ok: false, error: 'Network fees changed. Review the refreshed quote.' }); return
      }
      if(checkoutId?.startsWith('chk_')||checkoutId?.startsWith('pos_')){
        const {verifiedPrivyUser,readCircleLink,circleLinkKey}=await import('./privy-circle-link.js')
        const identity=await verifiedPrivyUser(req),link=await readCircleLink(circleLinkKey(identity.userId,'solana','payment'))
        if(!link||link.privyUserId!==identity.userId||link.circleWalletAddress!==fromPubkey.toBase58())throw Object.assign(Error('Use your verified Pocket payment wallet.'),{status:403})
        if(checkoutId.startsWith('pos_')){qrOwner=identity.userId;await (await import('./qr-purchase-allowance.js')).reserveQrFeeAllowance(identity.userId,accepted)}
        else await (await import('./checkout-wallet-allowance.js')).checkCheckoutWalletAllowance(identity.userId,{id:checkoutId,network:'solana',asset,amount,recipient:to!,payer:from!},false)
      }
      await rememberMerchantFeeQuote(feeQuoteToken!,accepted)
      if(accepted.mode==='net'){gasRecoveryRaw=BigInt(accepted.networkFeeUnits)}
      // Gross quotes retain the lower live reimbursement when costs fall.
    }
    const treasuryRaw = feeRaw + gasRecoveryRaw
    const recipientRaw=feeMode==='net'?totalRaw-treasuryRaw:totalRaw
    const requiredRaw = feeMode==='net'?totalRaw:totalRaw + treasuryRaw
    if(recipientRaw<=0n)throw Error('Amount cannot cover payment fees.')
    tx.instructions[paymentInstructionIndex]=createTransferCheckedInstruction(fromATA,mint,toATA,fromPubkey,recipientRaw,USDC_DECIMALS)
    if (fromAmount === null || fromAmount < requiredRaw) {
      res.status(400).json({ ok: false, error: `Insufficient ${asset} to cover the amount and fees. Try a lower amount.` }); return
    }
    const finalFees=isWithdraw?[]:checkoutSolanaTransfers(routing,feeRaw,gasRecoveryRaw,getSolanaTreasury(1n)!.toBase58())
    if(finalFees.length!==feeAccounts.length)throw Error('Fee transfer topology changed.')
    finalFees.forEach((row,index)=>{if(row.recipient!==feeAccounts[index].recipient)throw Error('Fee destination changed.');tx.instructions[paymentInstructionIndex+1+index]=createTransferCheckedInstruction(fromATA,mint,feeAccounts[index].ata,fromPubkey,row.units,USDC_DECIMALS)})

    // Relayer partial-signs as fee payer
    await assertSolanaSponsorshipRunning()
    tx.partialSign(relayer)

    const serialised = tx.serialize({ requireAllSignatures: false })
    const result={
      ok: true, asset,
      tx: Buffer.from(serialised).toString('base64'),
      lastValidBlockHeight,
      feeAmount: formatUsdc(feeRaw),
      totalAmount: formatUsdc(requiredRaw),
      recipientAmount: formatUsdc(recipientRaw),
      gasRecoveryAmount: formatUsdc(gasRecoveryRaw),
      ataRecoveryApplied: createsRecipientAta,
    }
    res.json(qrOwner&&accepted?await (await import('./qr-solana-build.js')).rememberQrSolanaBuild(qrOwner,accepted.id,result):result)
  } catch (err) {
    res.status((err as Error & {status?:number}).status || 500).json({ ok: false, error: (err as Error).message, ...((err as {code?:string}).code?{code:(err as {code?:string}).code}:{}) })
  }
}

// ── POST /api/solana-relay ────────────────────────────────────────────────────
export async function relaySolanaTx(req: Request, res: Response): Promise<void> {
  const { tx: txBase64, lastValidBlockHeight } = req.body as { tx?: string; lastValidBlockHeight?: number }

  if (!txBase64) { res.status(400).json({ ok: false, error: 'Missing tx' }); return }
  if (!Number.isSafeInteger(lastValidBlockHeight)) {
    res.status(400).json({ ok: false, error: 'Missing lastValidBlockHeight' })
    return
  }

  let relayer: Keypair
  try { relayer = loadRelayer() }
  catch { res.status(503).json({ ok: false, error: 'Solana relay not configured' }); return }

  try {
    const connection = new Connection(getRpc(), 'confirmed')
    const txBytes    = decodeSignedTransaction(txBase64)
    const tx         = Transaction.from(txBytes)
    if (!tx.recentBlockhash) throw new Error('Signed Solana transaction is missing a blockhash')
    if (!tx.feePayer?.equals(relayer.publicKey) || !tx.verifySignatures(true)
      || !tx.signatures.some(item => !item.publicKey.equals(relayer.publicKey) && Boolean(item.signature))) {
      throw new Error('A relayer transaction with independent customer authorization is required')
    }

    await assertSolanaSponsorshipRunning()

    const txHash = await connection.sendRawTransaction(tx.serialize(), {
      skipPreflight: false,
      preflightCommitment: 'confirmed',
    })

    for (let attempt = 0; attempt < 5; attempt += 1) {
      if (attempt) await new Promise(resolve => setTimeout(resolve, 500))
      if (await hasLanded(connection, txHash)) {
        res.json({ ok: true, txHash, status: 'processed' })
        return
      }
    }
    res.json({ ok: true, txHash, status: 'submitted' })
    return
  } catch (err) {
    res.status((err as Error & {status?:number}).status || 400).json({ ok: false, error: (err as Error).message })
  }
}

// ── GET /api/solana-vault ─────────────────────────────────────────────────────
export async function getSolanaVaultAddress(req: Request, res: Response): Promise<void> {
  res.status(410).json({ ok: false, code: 'LEGACY_PAYMENT_RAIL_RETIRED', error: 'This payment method has been retired. Open the current Pocket checkout.' })
  return
}

// Unexported historical implementation. No route may invoke this function.
async function historicalSolanaVaultAddress(req: Request, res: Response): Promise<void> {
  // Historical implementation retained for incident review, never executed.
  const { linkId, recipient } = req.query as { linkId?: string; recipient?: string }
  if (!linkId || !recipient) { res.status(400).json({ ok: false, error: 'Missing linkId / recipient' }); return }
  try { parseSolanaAddress('Recipient address', recipient) }
  catch (err) { res.status(400).json({ ok: false, error: (err as Error).message }); return }

  // Return the vault WALLET address (public key), not the ATA.
  // Standard Solana UX: sender sends USDC to a wallet address and their
  // wallet auto-creates the ATA. The sweep reads the ATA derived from this key.
  const vaultKeypair = deriveVaultKeypair(linkId, recipient)
  res.json({ ok: true, vaultAddress: vaultKeypair.publicKey.toString() })
}

// ── POST /api/solana-sweep ────────────────────────────────────────────────────
export async function sweepSolanaVault(req: Request, res: Response): Promise<void> {
  res.status(410).json({ ok: false, code: 'LEGACY_PAYMENT_RAIL_RETIRED', error: 'This payment method has been retired. Open the current Pocket checkout.' })
  return
}

// Unexported historical implementation. No route may invoke this function.
async function historicalSolanaVaultSweep(req: Request, res: Response): Promise<void> {
  // Historical implementation retained for incident review, never executed.
  const { linkId, recipient } = req.body as { linkId?: string; recipient?: string }
  if (!linkId || !recipient) { res.status(400).json({ ok: false, error: 'Missing linkId / recipient' }); return }

  let relayer: Keypair
  try { relayer = loadRelayer() }
  catch { res.status(503).json({ ok: false, error: 'Solana relay not configured' }); return }

  try {
    const connection   = new Connection(getRpc(), 'confirmed')
    const recipientPubkey = parseSolanaAddress('Recipient address', recipient)
    const vaultKeypair = deriveVaultKeypair(linkId, recipient)
    const vaultATA     = await getAssociatedTokenAddress(USDC_MINT, vaultKeypair.publicKey)

    // Check USDC balance at vault ATA
    let balanceRaw = 0n
    try {
      balanceRaw = await readTokenAccountAmount(connection, vaultATA) ?? 0n
    } catch {
      res.json({ ok: false, status: 'waiting' }); return
    }

    if (balanceRaw === 0n) { res.json({ ok: false, status: 'waiting' }); return }

    const { blockhash, lastValidBlockHeight } = await connection.getLatestBlockhash()
    const tx = new Transaction({ feePayer: relayer.publicKey, recentBlockhash: blockhash })

    const { ata: recipientATA, created: createsRecipientAta } = await ensureATA(connection, tx, USDC_MINT, recipientPubkey, relayer.publicKey)

    const feeRaw         = balanceRaw * BigInt(PLATFORM_FEE_BPS) / 10_000n
    const gasRecoveryRaw = getGasRecoveryRaw(balanceRaw, feeRaw, createsRecipientAta)
    const treasuryRaw    = feeRaw + gasRecoveryRaw
    const recipientRaw   = balanceRaw - treasuryRaw
    if (recipientRaw <= 0n) { res.status(400).json({ ok: false, error: 'Vault balance too small after fees' }); return }

    tx.add(createTransferCheckedInstruction(
      vaultATA, USDC_MINT, recipientATA, vaultKeypair.publicKey, recipientRaw, USDC_DECIMALS,
    ))

    const treasuryPubkey = getSolanaTreasury(treasuryRaw)
    if (treasuryPubkey) {
      const { ata: treasuryATA } = await ensureATA(connection, tx, USDC_MINT, treasuryPubkey, relayer.publicKey)
      tx.add(createTransferCheckedInstruction(
        vaultATA, USDC_MINT, treasuryATA, vaultKeypair.publicKey, treasuryRaw, USDC_DECIMALS,
      ))
    }

    // Close the vault ATA after sweeping — returns the ~0.002 SOL rent back to
    // the relayer, keeping the relayer self-funded without manual top-ups.
    tx.add(createCloseTokenAccountInstruction(
      vaultATA,                // account to close (now empty)
      relayer.publicKey,       // rent destination → relayer recoups SOL
      vaultKeypair.publicKey,  // authority
    ))

    await assertSolanaSponsorshipRunning()

    tx.partialSign(relayer)
    tx.partialSign(vaultKeypair)

    await assertSolanaSponsorshipRunning()

    const txHash = await connection.sendRawTransaction(tx.serialize(), {
      skipPreflight:        false,
      preflightCommitment:  'confirmed',
      maxRetries:           5,
    })
    await connection.confirmTransaction({ signature: txHash, blockhash, lastValidBlockHeight }, 'confirmed')

    res.json({
      ok: true,
      status: 'swept',
      txHash,
      recipientAmount: recipientRaw.toString(),
      feeAmount: feeRaw.toString(),
      gasRecoveryAmount: gasRecoveryRaw.toString(),
      ataRecoveryApplied: createsRecipientAta,
    })
  } catch (err) {
    const msg = (err as Error).message ?? 'Unknown sweep error'
    console.error('[solana-sweep] failed:', msg)
    res.status(500).json({ ok: false, error: msg })
  }
}

