import {readDurableJson} from '../render-durable-store.js'
import type { Request, Response } from 'express'
import { createWalletClient, getAddress, http, isAddress, zeroAddress, type Address } from 'viem'
import { polygon } from 'viem/chains'
import { verifiedPrivyUser, circleLinkKey, readCircleLink } from '../privy-circle-link.js'

export const base = { chainId: '8453', token: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913' }
export const cash = { chainId: '137', token: '0xC011a7E12a19f7B1f670d46F03B03f3342E82DFB' }
type Direction = 'fund' | 'withdraw'
class ReviewError extends Error {
  constructor(readonly status: number, message: string) { super(message) }
}

function valid(value: unknown): value is Address {
  return typeof value === 'string' && isAddress(value) && value !== zeroAddress
}
function units(value: unknown): value is string {
  return typeof value === 'string' && /^[1-9]\d{0,17}$/.test(value)
}

// Keep quoted service and network costs separate from price impact.
export function quoteDetails(q:{estFeeBreakdown?:Record<string,unknown>;estToTokenBaseUnit:string}){
  const b=q.estFeeBreakdown
  if(!b)return {}
  const parts=[b.appFeeUsd,b.fillCostUsd,b.gasUsd]
  const fee=parts.every(n=>typeof n==='number'&&Number.isFinite(n)&&n>=0)
    ?Math.round((parts as number[]).reduce((a,n)=>a+n,0)*1e6):NaN
  const min=typeof b.minReceived==='number'?Math.round(b.minReceived*1e6):NaN
  return {...(Number.isSafeInteger(fee)&&{feeUsdUnits:String(fee)}),
    ...(Number.isSafeInteger(min)&&min>0&&BigInt(min)<=BigInt(q.estToTokenBaseUnit)&&{minimumUnits:String(min)})}
}
export function bridgeRequest(direction: Direction, amount: string, wallets: {base: Address, market: Address}) {
  if (!units(amount) || !['fund','withdraw'].includes(direction)) throw new ReviewError(400, 'Check the amount.')
  if (!valid(wallets.base) || !valid(wallets.market) || getAddress(wallets.base) === getAddress(wallets.market))
    throw new ReviewError(409, 'Check your wallets.')
  const [from, to] = direction === 'fund' ? [base, cash] : [cash, base]
  return {
    fromChainId: from.chainId, fromTokenAddress: from.token, fromAmountBaseUnit: amount,
    toChainId: to.chainId, toTokenAddress: to.token,
    recipientAddress: direction === 'fund' ? wallets.market : wallets.base,
  }
}

// Read only. Provisioning must first verify Circle signing and Polymarket authentication.
// Neither a linked login wallet nor the Base smart account is proof of signing authority.
type Binding={userId:string;baseId:string;baseAddress:Address;owner:Address;provider:'circle';verified:true}
const baseLink=(id:string)=>readCircleLink(circleLinkKey(id,'base','payment'))
export function verifiedMarketOwner(id:string,link:Awaited<ReturnType<typeof baseLink>>,binding?:Binding){
  if(!id||!link?.circleWalletId||link.privyUserId!==id||link.chain!=='base'||link.purpose!=='payment'||
    link.circleBlockchain!=='BASE'||!valid(link.circleWalletAddress)||binding?.verified!==true||
    binding.provider!=='circle'||binding.userId!==id||binding.baseId!==link.circleWalletId||
    !valid(binding.baseAddress)||getAddress(binding.baseAddress)!==getAddress(link.circleWalletAddress)||
    !valid(binding.owner))throw new ReviewError(409,'Verify your market wallet.')
  return getAddress(binding.owner)
}
async function marketOwner(id:string,link?:Awaited<ReturnType<typeof baseLink>>){
  const baseAccount=link??await baseLink(id)
  const saved=await readDurableJson<import('./polymarket-setup.js').Setup>('pocket:polymarket:signer-setup:v1:'+id)
  if(!baseAccount||!saved?.walletId||saved.baseId!==baseAccount.circleWalletId||!valid(saved.address)||
    !valid(baseAccount.circleWalletAddress)||getAddress(baseAccount.circleWalletAddress)===getAddress(saved.address))
    throw new ReviewError(409,'Check your Polymarket account.')
  const owner=getAddress(saved.address)
  const {marketLogin}=await import('./polymarket-credentials.js')
  if(await marketLogin({id,walletId:saved.walletId,address:owner})!=='saved')throw new ReviewError(409,'Verify Polymarket sign-in.')
  if(baseAccount.privyUserId!==id||baseAccount.chain!=='base'||baseAccount.purpose!=='payment'||baseAccount.circleBlockchain!=='BASE')throw new ReviewError(409,'Check your Base wallet.')
  return owner
}

// Address derivation only. Never deploy a wallet or sign an approval from a quote.
export async function deriveMarketWallet(owner: Address) {
  const { RelayClient } = await import('@polymarket/builder-relayer-client')
  const rpc = process.env.POLYMARKET_RPC_URL || process.env.POLYGON_RPC_URL
  const chain = rpc ? {...polygon, rpcUrls: {default: {http: [rpc]}}} : polygon
  const wallet = createWalletClient({account: owner, chain, transport: http()})
  const relay = new RelayClient('https://relayer-v2.polymarket.com', 137, wallet, undefined, undefined, {chain})
  return getAddress(await relay.deriveDepositWalletAddress())
}

async function bridge(path: 'quote' | 'supported-assets', data?: ReturnType<typeof bridgeRequest>) {
  const response = await fetch('https://bridge.polymarket.com/' + path, {
    method: data ? 'POST' : 'GET', redirect: 'error', signal: AbortSignal.timeout(6000),
    ...(data && {headers: {'Content-Type':'application/json'}, body: JSON.stringify(data)}),
  })
  if (response.status === 429) throw new ReviewError(429, 'Please wait a moment and try again.')
  if (data && [400,422].includes(response.status)) throw new ReviewError(422, 'No quote for this amount.')
  if (!response.ok) throw Error('Bridge unavailable')
  return response.json()
}

const limits=new Map<string,{expires:number,result:Promise<number>}>()
export async function bridgeMinimum(assetIn=base) {
  const minimum=limits.get(assetIn.chainId)
  if (minimum && Date.now() < minimum.expires) return minimum.result
  const result = bridge('supported-assets').then(({supportedAssets}) => {
    const asset = supportedAssets.find((a: {chainId: string, token?: {address: string, decimals: number}}) =>
      String(a.chainId) === assetIn.chainId && a.token?.address?.toLowerCase() === assetIn.token.toLowerCase() && a.token.decimals === 6)
    const n = asset?.minCheckoutUsd
    if (!Number.isFinite(n) || n < 0) throw Error('No Base route')
    return Number(n)
  })
  limits.set(assetIn.chainId,{expires: Date.now() + 60000, result})
  try { return await result } catch (e) { if (limits.get(assetIn.chainId)?.result === result) limits.delete(assetIn.chainId); throw e }
}

// Only for previews. Re-derive the destination at execution time.
export function cachedDerivation(read: typeof deriveMarketWallet, now = Date.now) {
  const entries = new Map<Address, {until:number, result:Promise<Address>}>()
  return async (owner: Address) => {
    const entry = entries.get(owner)
    if (entry && entry.until > now()) return entry.result
    if (entries.size >= 256) entries.delete(entries.keys().next().value!)
    const result = read(owner)
    entries.set(owner, {until:now()+60000, result})
    try { return await result } catch (e) {
      if (entries.get(owner)?.result === result) entries.delete(owner)
      throw e
    }
  }
}

export const marketIdentity = {
  enabled: () => process.env.POCKET_POLYMARKET_QUOTES === 'true',
  identity: async (req: Request) => (await verifiedPrivyUser(req)).userId,
  marketOwner, deriveMarketWallet:cachedDerivation(deriveMarketWallet),
}
export const cashDependencies = {
  ...marketIdentity,
  link: baseLink,
  baseMinimum:()=>bridgeMinimum(base),
  cashMinimum:()=>bridgeMinimum(cash),
  quote: (body: ReturnType<typeof bridgeRequest>) => bridge('quote', body),
}

export function createCashReview(overrides: Partial<typeof cashDependencies> = {}) {
  const d = {...cashDependencies, ...overrides}
  return async (req: Request, res: Response) => {
    res.setHeader('Cache-Control','no-store')
    if (!d.enabled()) return res.sendStatus(404)
    if (req.method !== 'POST') return res.sendStatus(405)
    try {
      const id = await d.identity(req).catch(() => '')
      if (!id) throw new ReviewError(401, 'Sign in to Pocket.')
      const {direction, amountUnits} = req.body ?? {}
      if (!['fund','withdraw'].includes(direction) || !units(amountUnits) || Object.keys(req.body).length !== 2)
        throw new ReviewError(400, 'Check the funding details.')
      {
        const min = await (direction==='fund'?d.baseMinimum():d.cashMinimum())
        if (BigInt(amountUnits) < BigInt(Math.ceil(min * 1e6)))
          throw new ReviewError(422, 'Minimum is $' + min + '.')
      }
      const link = await d.link(id)
      if (!link?.circleWalletId || link.privyUserId !== id || link.chain !== 'base' || link.purpose !== 'payment' ||
          link.circleBlockchain !== 'BASE' || !valid(link.circleWalletAddress))
        throw new ReviewError(409, 'Reconnect your Base wallet.')
      const owner = await d.marketOwner(id,link)
      const market = await d.deriveMarketWallet(owner)
      const request = bridgeRequest(direction, amountUnits, {base: link.circleWalletAddress, market})
      const q = await d.quote(request)
      if (!units(q?.estToTokenBaseUnit) || typeof q.quoteId !== 'string' || !q.quoteId.trim()) throw Error('Incomplete quote')
      return res.json({ok:true, direction, amountUnits, estimatedReceiveUnits:q.estToTokenBaseUnit,
        source:direction === 'fund' ? 'USDC' : 'pUSD', destination:direction === 'fund' ? 'pUSD' : 'USDC',
        estimateOnly:true})
    } catch (e) {
      if (e instanceof ReviewError) return res.status(e.status).json({ok:false,error:e.message})
      return res.status(503).json({ok:false,error:'Could not get a quote. Try again.'})
    }
  }
}
export default createCashReview()
