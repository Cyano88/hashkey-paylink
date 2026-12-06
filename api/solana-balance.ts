import { POCKET_USDT_ASSETS } from '../src/pocket/lib/pocketUsdtAssets.js'
/**
 * /api/solana-balance
 *
 * Server-side proxy for Solana USDC balance reads. The dashboard uses this
 * read-only endpoint so balance indexing goes through the configured private
 * backend RPC instead of browser-origin RPC calls.
 *
 * Body: { accountAddress: string }
 * Response: { ok: true, balance: string, ata: string | null }
 */

import type { Request, Response } from 'express'
import { Connection, PublicKey } from '@solana/web3.js'
import { solanaReadFetch } from './solana-read.js'
import {
  SOLANA_ASSOCIATED_TOKEN_PROGRAM_ID, SOLANA_TOKEN_PROGRAM_ID,
  getAssociatedTokenAddress,
  readTokenAccountAmount,
} from './solana-token.js'

const USDC_MINT = new PublicKey('EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v')
const PUBLIC_SOLANA_RPC_URL = 'https://api.mainnet-beta.solana.com'

export async function readSolanaUsdcBalance(accountAddress: string, fetcher: typeof fetch = solanaReadFetch, asset: 'USDC'|'USDT' = 'USDC') {
  const owner = new PublicKey(accountAddress)
  const ata = await getAssociatedTokenAddress(asset === 'USDT' ? new PublicKey(POCKET_USDT_ASSETS.solana.address) : USDC_MINT, owner, true)
  const connection = new Connection(PUBLIC_SOLANA_RPC_URL, {
    commitment: 'confirmed', disableRetryOnRateLimit: true, fetch: fetcher,
  })
  const amount = await readTokenAccountAmount(connection, ata)
  return amount === null ? { balance: 0n, ata: null } : { balance: amount, ata: ata.toBase58() }
}

// World pays redeemed outcomes to the owner's settlement associated token account.
const WORLD_CASH_MINT = new PublicKey('CASHx9KJUStyftLFWGvEVf59SGeG9sh5FfcnZMVPCASH')
let worldCashProgram: PublicKey | undefined
let worldCashProgramRead: Promise<PublicKey> | undefined
async function readWorldCashProgram(connection: Connection) {
  if (worldCashProgram) return worldCashProgram
  worldCashProgramRead ??= connection.getAccountInfo(WORLD_CASH_MINT).then(info => {
    const program = info?.owner
    if (!program || !(program.equals(SOLANA_TOKEN_PROGRAM_ID) || program.toBase58() === 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb')) throw Error('Unknown settlement mint.')
    worldCashProgram = program
    return program
  })
  try { return await worldCashProgramRead }
  catch (error) { worldCashProgramRead = undefined; throw error }
}
async function readWorldSettlementBalance(address: string) {
  const owner = new PublicKey(address)
  const connection = new Connection(PUBLIC_SOLANA_RPC_URL, {commitment:'confirmed', fetch:solanaReadFetch, disableRetryOnRateLimit:true})
  const program = await readWorldCashProgram(connection)
  const [ata] = PublicKey.findProgramAddressSync([owner.toBuffer(),program.toBuffer(),WORLD_CASH_MINT.toBuffer()],SOLANA_ASSOCIATED_TOKEN_PROGRAM_ID)
  const account = await connection.getAccountInfo(ata)
  if(!account)return {balance:0n,ata:null}
  if(!account.owner.equals(program)||account.data.length<72||!account.data.subarray(0,32).equals(WORLD_CASH_MINT.toBuffer())||!account.data.subarray(32,64).equals(owner.toBuffer())) throw Error('Invalid settlement account.')
  return {balance:account.data.readBigUInt64LE(64),ata:ata.toBase58()}
}

export default async function handler(req: Request, res: Response) {
  if (req.method !== 'POST') {
    return res.status(405).json({ ok: false, error: 'Method not allowed' })
  }

  const { accountAddress } = (req.body ?? {}) as Record<string, string>
  if (typeof accountAddress !== 'string' || !accountAddress.trim()) {
    return res.status(400).json({ ok: false, error: 'accountAddress required' })
  }

  if(req.body.asset !== undefined && !['USDC','USDT','CASH'].includes(req.body.asset)) return res.status(400).json({ok:false,error:'Unsupported Solana balance asset.'})
  try {
    const result = req.body.asset === 'CASH' ? await readWorldSettlementBalance(accountAddress) : await readSolanaUsdcBalance(accountAddress, solanaReadFetch, req.body.asset || 'USDC')
    return res.json({ ok: true, balance: result.balance.toString(), ata: result.ata })
  } catch (error) {
    const invalidAddress = (() => {
      try { new PublicKey(accountAddress); return false } catch { return true }
    })()
    if (!invalidAddress) console.error('[solana-balance] balance query failed', { errorType: error instanceof Error ? error.name : 'UnknownError' })
    return res.status(invalidAddress ? 400 : 500).json({ ok: false, error: invalidAddress ? 'Invalid Solana wallet address' : 'Solana balance query failed' })
  }
}
