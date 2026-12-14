import { monitorPostgres } from './postgres-connection.js'
import type { Request, Response } from 'express'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import crypto from 'node:crypto'
import pg from 'pg'
import { archivePayment, type ArchiveResult } from './og-storage.js'
import { readDurableJson, writeDurableJson } from './render-durable-store.js'
import {
  circlePocketIdentityErrorStatus,
  circlePocketIdentityId,
  resolveCirclePocketIdentity,
  type CirclePocketIdentity,
} from './circle-pocket-identity.js'

const { Pool } = pg
const DATABASE_URL = (process.env.DATABASE_URL ?? process.env.POSTGRES_URL ?? '').trim()
const pool = DATABASE_URL
  ? new Pool({
      connectionString: DATABASE_URL,
      ssl: DATABASE_URL.includes('localhost') || DATABASE_URL.includes('127.0.0.1')
        ? false
        : { rejectUnauthorized: false },
    })
  : null
monitorPostgres(pool, 'helper-profile')

const STORE_PATH = process.env.HELPER_PROFILE_STORE
  ?? (process.env.DATA_PATH ? `${process.env.DATA_PATH}/helper-profiles.json` : './data/helper-profiles.json')
const HELPER_PROFILE_STORE_KEY = (process.env.HELPER_PROFILE_STORE_KEY ?? 'hashpaylink:helper-profiles').trim()

type HelperMemoryProof = ArchiveResult & {
  ogExplorer: string
  archivedAt: number
}

type HelperProfile = {
  id: string
  payer: string
  displayName: string
  ownerKey?: string
  accessPayer?: string
  telegramHandle?: string
  accessEventId?: string
  preferredPaymentWallet?: string
  preferredPaymentNetwork?: string
  preferredPaymentEvmWallet?: string
  preferredPaymentSolanaWallet?: string
  preferences?: string[]
  memorySummary?: string
  memoryProof?: HelperMemoryProof
  helperThread?: HelperThreadMessage[]
  createdAt: number
  updatedAt: number
}

type Store = {
  profiles: Record<string, HelperProfile>
}

type HelperThreadMessage = {
  id: string
  mode?: string
  subMode?: string
  question?: string
  answer: string
  paylink?: StoredPaylink
  actionLinks?: Array<{ label: string; url: string }>
  receiptId?: string
  txHash?: string
  createdAt: number
}

type StoredPaylink = {
  id?: string
  eventId?: string
  kind?: 'payment-request' | 'polymarket-funding' | 'bank-receive'
  mode: string
  wallet: string
  network?: string
  evmWallet?: string
  solanaWallet?: string
  polymarketWallet?: string
  label: string
  target: string
  amount: string
  payUrl?: string
  dashboardUrl?: string
  currency?: 'USDC' | 'NGN'
  recipientLabel?: string
}

let pgSchemaReady: Promise<void> | null = null

function cleanString(value: unknown, max = 256) {
  return String(value ?? '').trim().slice(0, max)
}

function normalizePayer(value: unknown) {
  return cleanString(value, 128)
}

function cleanList(value: unknown) {
  if (!Array.isArray(value)) return []
  return value.map(item => cleanString(item, 80)).filter(Boolean).slice(0, 12)
}

function cleanActionLinks(value: unknown) {
  if (!Array.isArray(value)) return []
  return value.map(item => {
    const record = item && typeof item === 'object' ? item as Record<string, unknown> : {}
    const label = cleanString(record.label, 40)
    const url = cleanString(record.url, 500)
    if (!label || !url || !/^\/|^https?:\/\//i.test(url)) return null
    return { label, url }
  }).filter(Boolean).slice(0, 4) as Array<{ label: string; url: string }>
}

function cleanPaylink(value: unknown): StoredPaylink | undefined {
  const record = value && typeof value === 'object' ? value as Record<string, unknown> : null
  if (!record) return undefined
  const mode = cleanString(record.mode, 24)
  const wallet = cleanString(record.wallet, 120)
  const label = cleanString(record.label, 160)
  const target = cleanString(record.target, 120)
  const amount = cleanString(record.amount, 40)
  if (!mode || !wallet || !label || !target) return undefined
  const kind = cleanString(record.kind, 40)
  const payUrl = cleanString(record.payUrl, 500)
  const dashboardUrl = cleanString(record.dashboardUrl, 500)
  return {
    id: cleanString(record.id, 120) || undefined,
    eventId: cleanString(record.eventId, 120) || undefined,
    kind: kind === 'polymarket-funding' ? 'polymarket-funding' : kind === 'payment-request' ? 'payment-request' : kind === 'bank-receive' ? 'bank-receive' : undefined,
    mode,
    wallet,
    network: cleanString(record.network, 24) || undefined,
    evmWallet: cleanString(record.evmWallet, 120) || undefined,
    solanaWallet: cleanString(record.solanaWallet, 120) || undefined,
    polymarketWallet: cleanString(record.polymarketWallet, 120) || undefined,
    label,
    target,
    amount,
    payUrl: payUrl && /^\/|^https?:\/\//i.test(payUrl) ? payUrl : undefined,
    dashboardUrl: dashboardUrl && /^\/|^https?:\/\//i.test(dashboardUrl) ? dashboardUrl : undefined,
    currency: record.currency === 'NGN' ? 'NGN' : record.currency === 'USDC' ? 'USDC' : undefined,
    recipientLabel: cleanString(record.recipientLabel, 120) || undefined,
  }
}

function cleanThreadId(value: unknown, fallback: string) {
  const id = cleanString(value, 80).replace(/[^a-zA-Z0-9:_-]/g, '')
  return id || fallback
}

function normalizeThreadMessage(row: Record<string, unknown>): HelperThreadMessage {
  return {
    id: cleanString(row.id, 80),
    mode: cleanString(row.mode, 40) || undefined,
    subMode: cleanString(row.sub_mode, 40) || undefined,
    question: cleanString(row.question, 500) || undefined,
    answer: cleanString(row.answer, 2000),
    paylink: cleanPaylink(row.paylink),
    actionLinks: cleanActionLinks(row.action_links),
    receiptId: cleanString(row.receipt_id, 120) || undefined,
    txHash: cleanString(row.tx_hash, 120) || undefined,
    createdAt: Number(row.created_at) || Date.now(),
  }
}

function compactMemoryText(value: string, max = 180) {
  return value.replace(/\s+/g, ' ').trim().slice(0, max)
}

function inferTopics(text: string) {
  const value = text.toLowerCase()
  return [
    value.includes('polymarket') && 'Polymarket',
    value.includes('stream') && 'HashpayStream',
    value.includes('agent') && 'agent setup',
    value.includes('wallet') && 'wallets',
    value.includes('base') && 'Base',
    value.includes('arc') && 'Arc',
    value.includes('circle') && 'Circle',
    value.includes('0g') && '0G proofs',
    value.includes('payment') && 'payments',
  ].filter(Boolean) as string[]
}

function deriveMemorySummary(input: {
  existing?: string
  displayName: string
  question?: string
  answer?: string
}) {
  const base = input.existing?.trim()
    || `Prefers to be called ${input.displayName}. Uses Hash PayLink Agent Helper for payments, Polymarket funding, HashpayStream, planning, and agent setup.`
  const question = compactMemoryText(input.question ?? '', 120)
  if (!question) return base.slice(0, 1600)

  const topics = inferTopics(`${input.question ?? ''}\n${input.answer ?? ''}`).join(', ')
  const answerHint = compactMemoryText((input.answer ?? '').split('\n').find(line => line.trim().length > 40) ?? '', 120)
  const note = `Recent need: ${question}${topics ? ` (${topics})` : ''}.`
  const updated = answerHint ? `${base}\n${note} Helpful framing: ${answerHint}` : `${base}\n${note}`
  const uniqueLines = Array.from(new Set(updated.split('\n').map(line => line.trim()).filter(Boolean)))
  return uniqueLines.slice(-8).join('\n').slice(-1600)
}

async function readStore(): Promise<Store> {
  try {
    const remote = await readDurableJson<Partial<Store>>(HELPER_PROFILE_STORE_KEY)
    if (remote) return { profiles: remote.profiles ?? {} }
  } catch (err) {
    console.warn('[helper-profile] durable load failed; using file fallback.', err instanceof Error ? err.message : String(err))
  }

  try {
    return JSON.parse(await readFile(STORE_PATH, 'utf8')) as Store
  } catch {
    return { profiles: {} }
  }
}

async function ensurePgSchema() {
  if (!pool) return
  pgSchemaReady ??= pool.query(`
    create table if not exists helper_profiles (
      id text primary key,
      profile jsonb not null,
      created_at bigint not null,
      updated_at bigint not null
    );
    create table if not exists helper_thread_messages (
      profile_id text not null references helper_profiles(id) on delete cascade,
      thread_id text not null,
      id text not null,
      mode text,
      sub_mode text,
      question text,
      answer text not null,
      paylink jsonb,
      action_links jsonb not null default '[]'::jsonb,
      receipt_id text,
      tx_hash text,
      created_at bigint not null,
      primary key (profile_id, thread_id, id)
    );
    alter table helper_thread_messages
      add column if not exists paylink jsonb;
    create index if not exists helper_thread_messages_profile_created_idx
      on helper_thread_messages(profile_id, created_at desc);
  `).then(() => undefined).catch(error => { pgSchemaReady = null; throw error })
  await pgSchemaReady
}

function profileWithoutThread(profile: HelperProfile): HelperProfile {
  const { helperThread: _helperThread, ...rest } = profile
  return rest
}

async function readPgProfile(id: string, threadId?: string): Promise<HelperProfile | undefined> {
  if (!pool) return undefined
  await ensurePgSchema()
  const profileRow = await pool.query('select profile from helper_profiles where id = $1 limit 1', [id])
  if (!profileRow.rowCount) return undefined
  const profile = profileRow.rows[0].profile as HelperProfile
  const messageRows = threadId
    ? await pool.query(
        `select * from helper_thread_messages
          where profile_id = $1 and thread_id = $2
          order by created_at desc
          limit 80`,
        [id, threadId],
      )
    : await pool.query(
        `select * from helper_thread_messages
          where profile_id = $1
          order by created_at desc
          limit 80`,
        [id],
      )
  return {
    ...profile,
    helperThread: messageRows.rows.reverse().map(row => normalizeThreadMessage(row)),
  }
}

async function writePgProfile(profile: HelperProfile) {
  if (!pool) return
  await ensurePgSchema()
  const stored = profileWithoutThread(profile)
  await pool.query(
    `insert into helper_profiles (id, profile, created_at, updated_at)
      values ($1, $2::jsonb, $3, $4)
      on conflict (id) do update set profile = excluded.profile, updated_at = excluded.updated_at`,
    [profile.id, JSON.stringify(stored), stored.createdAt, stored.updatedAt],
  )
}

async function appendPgThreadMessage(profileId: string, threadId: string, message: HelperThreadMessage) {
  if (!pool) return
  await ensurePgSchema()
  await pool.query(
    `insert into helper_thread_messages
      (profile_id, thread_id, id, mode, sub_mode, question, answer, paylink, action_links, receipt_id, tx_hash, created_at)
      values ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9::jsonb, $10, $11, $12)
      on conflict (profile_id, thread_id, id) do update set
        mode = excluded.mode,
        sub_mode = excluded.sub_mode,
        question = excluded.question,
        answer = excluded.answer,
        paylink = excluded.paylink,
        action_links = excluded.action_links,
        receipt_id = excluded.receipt_id,
        tx_hash = excluded.tx_hash,
        created_at = excluded.created_at`,
    [
      profileId,
      threadId,
      message.id,
      message.mode || null,
      message.subMode || null,
      message.question || null,
      message.answer,
      message.paylink ? JSON.stringify(message.paylink) : null,
      JSON.stringify(message.actionLinks ?? []),
      message.receiptId || null,
      message.txHash || null,
      message.createdAt,
    ],
  )
  await pool.query(
    `delete from helper_thread_messages
      where profile_id = $1 and ctid not in (
        select ctid from helper_thread_messages
        where profile_id = $1
        order by created_at desc
        limit 160
      )`,
    [profileId],
  )
}

async function clearPgThread(profileId: string, threadId?: string) {
  if (!pool) return
  await ensurePgSchema()
  if (threadId) {
    await pool.query('delete from helper_thread_messages where profile_id = $1 and thread_id = $2', [profileId, threadId])
    return
  }
  await pool.query('delete from helper_thread_messages where profile_id = $1', [profileId])
}

async function writeStore(store: Store) {
  await mkdir(dirname(STORE_PATH), { recursive: true })
  const serialized = JSON.stringify(store, null, 2)
  await writeFile(STORE_PATH, serialized, 'utf8')
  try {
    await writeDurableJson(HELPER_PROFILE_STORE_KEY, store)
  } catch (err) {
    console.warn('[helper-profile] durable save failed; file fallback saved.', err instanceof Error ? err.message : String(err))
  }
}

function publicProfile(profile: HelperProfile | undefined) {
  return profile ?? null
}

export async function readHelperProfileMemory(identity: CirclePocketIdentity) {
  const id = circlePocketIdentityId(identity)
  const profile = pool ? await readPgProfile(id) : (await readStore()).profiles[id]
  return cleanString(profile?.memorySummary, 2600)
}

export async function deleteHelperProfile(identity: CirclePocketIdentity) {
  const id = circlePocketIdentityId(identity)
  if (pool) {
    await ensurePgSchema()
    await pool.query('delete from helper_profiles where id = $1', [id])
    return
  }
  const current = await readStore()
  delete current.profiles[id]
  await writeStore(current)
}

async function checkpointMemory(profile: HelperProfile) {
  const ts = Date.now()
  const commitmentSecret = (process.env.OG_MEMORY_COMMITMENT_SECRET || process.env.DEVELOPER_PORTAL_SECRET || '').trim()
  if (!commitmentSecret) {
    console.warn('[helper-profile] skipping public 0G memory commitment because OG_MEMORY_COMMITMENT_SECRET is not configured.')
    return undefined
  }
  const memoryHash = crypto.createHmac('sha256', commitmentSecret).update(JSON.stringify({
    payer: profile.payer,
    displayName: profile.displayName,
    preferences: profile.preferences ?? [],
    memorySummary: profile.memorySummary ?? '',
    ts,
  })).digest('hex')

  const result = await archivePayment({
    eventId: `helper-memory-${crypto.randomBytes(12).toString('hex')}`,
    txHash: `memory_${memoryHash}`,
    chain: '0G Memory',
    payer: 'private-pocket-memory',
    amount: '0',
    ts,
    source: 'helper-memory',
    metadata: {
      type: 'hashpaylink_helper_memory_checkpoint',
      memoryHash,
      privacy: 'non_correlatable_content_hash_only',
    },
  })

  if (!result) return undefined
  return {
    ...result,
    ogExplorer: `https://chainscan.0g.ai/tx/${result.ogTxHash}`,
    archivedAt: ts,
  }
}

export default async function handler(req: Request, res: Response) {
  if (req.method !== 'GET' && req.method !== 'POST') {
    return res.status(405).json({ ok: false, error: 'Method not allowed' })
  }

  let identity: CirclePocketIdentity
  try {
    identity = await resolveCirclePocketIdentity(req)
  } catch (error) {
    const status = circlePocketIdentityErrorStatus(error)
    return res.status(status).json({ ok: false, error: error instanceof Error ? error.message : 'Unauthorized.' })
  }

  const id = circlePocketIdentityId(identity)

  if (req.method === 'GET') {
    const threadId = cleanString(req.query.threadId, 80) || undefined
    if (pool) {
      const pgProfile = await readPgProfile(id, threadId)
      return res.json({ ok: true, profile: publicProfile(pgProfile) })
    }
    const store = await readStore()
    return res.json({ ok: true, profile: publicProfile(store.profiles[id]) })
  }

  const action = cleanString(req.body?.action, 32) || 'save'
  const payer = normalizePayer(req.body?.payer)
  const storageKey = identity.storageKey
  const requestThreadId = cleanThreadId(req.body?.threadId, `mode:${cleanString(req.body?.mode, 40) || 'general'}`)
  let store: Store | null = null
  let existing: HelperProfile | undefined
  if (pool) {
    existing = await readPgProfile(id, requestThreadId)
  } else {
    store = await readStore()
    existing = store.profiles[id]
  }
  const now = Date.now()
  const displayName = cleanString(req.body?.displayName, 80) || existing?.displayName || payer || 'Circle Pocket user'
  const requestedMemory = cleanString(req.body?.memorySummary, 1600)
  const question = cleanString(req.body?.question, 1000)
  const answer = cleanString(req.body?.answer, 2000)
  const memorySummary = requestedMemory || deriveMemorySummary({
    existing: existing?.memorySummary,
    displayName,
    question,
    answer,
  })

  const helperThread = existing?.helperThread ?? []

  const next: HelperProfile = {
    id,
    payer: payer || existing?.payer || displayName,
    displayName,
    ownerKey: existing?.ownerKey,
    accessPayer: cleanString(req.body?.accessPayer, 128) || existing?.accessPayer || payer,
    telegramHandle: existing?.telegramHandle,
    accessEventId: cleanString(req.body?.accessEventId, 128) || existing?.accessEventId,
    preferredPaymentWallet: cleanString(req.body?.preferredPaymentWallet, 120) || existing?.preferredPaymentWallet,
    preferredPaymentNetwork: cleanString(req.body?.preferredPaymentNetwork, 24) || existing?.preferredPaymentNetwork,
    preferredPaymentEvmWallet: cleanString(req.body?.preferredPaymentEvmWallet, 120) || existing?.preferredPaymentEvmWallet,
    preferredPaymentSolanaWallet: cleanString(req.body?.preferredPaymentSolanaWallet, 120) || existing?.preferredPaymentSolanaWallet,
    preferences: cleanList(req.body?.preferences).length ? cleanList(req.body?.preferences) : existing?.preferences ?? [],
    memorySummary,
    memoryProof: existing?.memoryProof,
    helperThread,
    createdAt: existing?.createdAt ?? now,
    updatedAt: now,
  }

  if (action === 'append-thread') {
    const answer = cleanString(req.body?.answer, 1200)
    const paylink = cleanPaylink(req.body?.paylink)
    const actionLinks = cleanActionLinks(req.body?.actionLinks)
    if (!answer && !paylink && actionLinks.length === 0) {
      return res.status(400).json({ ok: false, error: 'Missing helper message.' })
    }
    const message: HelperThreadMessage = {
      id: cleanString(req.body?.id, 80) || `helper-${now.toString(36)}-${crypto.randomBytes(3).toString('hex')}`,
      mode: cleanString(req.body?.mode, 40),
      subMode: cleanString(req.body?.subMode, 40),
      question: cleanString(req.body?.question, 500),
      answer,
      paylink,
      actionLinks,
      receiptId: cleanString(req.body?.receiptId, 120),
      txHash: cleanString(req.body?.txHash, 120),
      createdAt: now,
    }
    next.helperThread = [...helperThread.filter(item => item.id !== message.id), message].slice(-24)
    if (pool) {
      await writePgProfile(next)
      await appendPgThreadMessage(id, requestThreadId, message)
      const saved = await readPgProfile(id, requestThreadId)
      return res.json({ ok: true, profile: publicProfile(saved ?? next), checkpointed: false })
    }
  }

  const clearedThread = action === 'clear-thread'
  if (clearedThread) {
    next.helperThread = []
    if (pool) {
      await writePgProfile(next)
      await clearPgThread(id, requestThreadId)
      const saved = await readPgProfile(id, requestThreadId)
      return res.json({ ok: true, profile: publicProfile(saved ?? next), cleared: true })
    }
  }

  if (action === 'checkpoint') {
    const proof = await checkpointMemory(next)
    if (proof) next.memoryProof = proof
  }

  if (pool) {
    await writePgProfile(next)
    const saved = await readPgProfile(id, requestThreadId)
    if (action === 'save' && memorySummary && memorySummary !== existing?.memorySummary) {
      void checkpointMemory(next).then(async proof => {
        if (!proof) return
        await writePgProfile({ ...next, memoryProof: proof })
      }).catch(error => console.warn('[helper-profile] background 0G memory checkpoint failed.', error instanceof Error ? error.message : String(error)))
    }
    return res.json({ ok: true, profile: publicProfile(saved ?? next), checkpointed: action === 'checkpoint' && !!next.memoryProof })
  }

  if (!store) store = await readStore()
  store.profiles[id] = next
  await writeStore(store)
  if (action === 'save' && memorySummary && memorySummary !== existing?.memorySummary) {
    void checkpointMemory(next).then(async proof => {
      if (!proof) return
      const latest = await readStore()
      const found = latest.profiles[id]
      if (!found) return
      latest.profiles[id] = { ...found, memoryProof: proof }
      await writeStore(latest)
    }).catch(error => console.warn('[helper-profile] background 0G memory checkpoint failed.', error instanceof Error ? error.message : String(error)))
  }
  return res.json({ ok: true, profile: publicProfile(next), checkpointed: action === 'checkpoint' && !!next.memoryProof, cleared: clearedThread })
}

export const __testHelperProfileIdentity = {
  profileId: (storageKey: string) => circlePocketIdentityId({ kind: storageKey.startsWith('privy:') ? 'privy' : 'browser', storageKey, subject: storageKey }),
  resolveProfileIdentity: resolveCirclePocketIdentity,
}


