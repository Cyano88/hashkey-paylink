import type { Request, Response } from "express";
import { verifiedPrivyUser } from "../privy-circle-link.js";
import { getPaycrestOfframpRate, resolvePaycrestOfframpAvailability } from "../paycrest-pos.js";

const CACHE_MS = 5 * 60_000;
const cache = new Map<string, {
  expiresAt: number;
  value: { maxUsdc: number; ngnEquivalent: number; asOf: number };
}>();
const pending = new Map<string, Promise<{
  maxUsdc: number;
  ngnEquivalent: number;
  asOf: number;
}>>();

async function readBankPayoutLimit(fiat: 'NGN' | 'UGX' | 'KES' | 'TZS' = 'NGN') {
  const now = Date.now();
  const cached = cache.get(fiat), inFlight = pending.get(fiat);
  if (cached && cached.expiresAt > now) return cached.value;
  if (inFlight) return inFlight;
  const work = (async () => {
    const configuredCeiling = Number(
      process.env.POCKET_BANK_PAYOUT_LIMIT_PROBE_USDC || 10_000,
    );
    const ceiling = Number.isFinite(configuredCeiling)
      ? Math.max(1, Math.min(Math.floor(configuredCeiling), 1_000_000))
      : 10_000;
    const availability = await resolvePaycrestOfframpAvailability({
      amount: String(ceiling),
      network: "base",
      token: "USDC",
      fiat,
      maxProbes: 10,
    });
    const maxUsdc = Number(availability.availableUsdc);
    if (
      !Number.isFinite(maxUsdc) ||
      maxUsdc <= 0 ||
      !Number.isFinite(availability.rate) ||
      availability.rate <= 0
    ) {
      throw new Error("Current bank payout capacity is unavailable.");
    }
    const value = {
      maxUsdc,
      ngnEquivalent: maxUsdc * availability.rate,
      asOf: Date.now(),
    };
    cache.set(fiat, { value, expiresAt: Date.now() + CACHE_MS });
    return value;
  })().finally(() => {
    pending.delete(fiat);
  });
  pending.set(fiat, work);
  return work;
}

// This map belongs to one HTTP review only. It contains public rates, never
// an allowance decision. The fee-inclusive debit is checked independently.
export type BankReviewRates = Map<string,{until:number;rate:Promise<number>}>
function sizeRate(fiat:string,size:number,rates?:BankReviewRates){
  const key=fiat+':'+size
  const pending=rates?.get(key)
  if(pending && pending.until>Date.now())return pending.rate
  const rate=getPaycrestOfframpRate({network:'base',token:'USDC',fiat,amount:String(size)})
  rates?.set(key,{until:Date.now()+5000,rate})
  return rate
}

export async function readPocketBankPayoutLimit(fiat: 'NGN' | 'UGX' | 'KES' | 'TZS' = 'NGN', reviewUnits?:number, quote?:import('./fx-quote.js').PocketFxQuote, rates?:BankReviewRates, warmOnly=false) {
  const known = cache.get(fiat)
  if (known && known.expiresAt > Date.now()) return known.value
  // A quote review only needs proof of capacity for this debit. Never
  // publish a single-size probe as the market-wide spending limit.
  if (reviewUnits && Number.isSafeInteger(reviewUnits) && reviewUnits > 0) {
    const configured = Number(process.env.POCKET_BANK_PAYOUT_LIMIT_PROBE_USDC || 10_000)
    const ceiling = Number.isFinite(configured) ? Math.max(1, Math.min(Math.floor(configured),1_000_000)) : 10_000
    const size = Math.ceil(reviewUnits / 1_000_000)
    if (size <= ceiling) {
      try {
        // Reuse only the matching Base USDC sell quote from this server review.
        const now = Date.now()
        const exact = quote && quote.source==='paycrest' && quote.side==='sell' &&
          (quote.asset??'USDC')==='USDC' && quote.currency===fiat && quote.amount===String(size) &&
          quote.stale===false && quote.expiresAt>now && quote.quotedAt<=now && now-quote.quotedAt<5000 &&
          Number.isFinite(quote.rate) && quote.rate>0
        const rate = exact ? quote.rate : await sizeRate(fiat,size,rates)
        const updated = cache.get(fiat)
        if (updated && updated.expiresAt > Date.now()) return updated.value
        if (Number.isFinite(rate) && rate > 0) return {maxUsdc:size, ngnEquivalent:size*rate, asOf:Date.now()}
      } catch { /* Use the full availability search when this size is unavailable. */ }
    }
  }
  if(warmOnly)throw Error('No exact rate available')
  return readBankPayoutLimit(fiat);
}

export default async function pocketSpendingLimitsHandler(
  req: Request,
  res: Response,
) {
  res.setHeader("Cache-Control", "private, no-store");
  if (req.method !== "GET")
    return res.status(405).json({ ok: false, error: "Method not allowed." });
  try {
    await verifiedPrivyUser(req);
    const country = req.query?.country;
    if (country !== undefined && country !== 'NG' && country !== 'UG' && country !== 'KE' && country !== 'TZ') return res.status(400).json({ok:false,error:'Unsupported payout country.'});
    const currency = country === 'TZ' ? 'TZS' : country === 'KE' ? 'KES' : country === 'UG' ? 'UGX' : 'NGN';
    const capacity = await readBankPayoutLimit(currency);
    return res.json({ ok: true, bankPayout: capacity, ...(country ? {countryLimits:{country,currency,availableMaximum:Math.floor(capacity.ngnEquivalent*100)/100,asOf:capacity.asOf,estimated:true,network:'base',asset:'USDC'}} : {}) });
  } catch (reason) {
    const status =
      reason && typeof reason === "object" && "status" in reason
        ? Number(reason.status)
        : 503;
    const message =
      reason instanceof Error
        ? reason.message
        : "Current bank payout limit is unavailable.";
    return res
      .status(Number.isFinite(status) ? status : 503)
      .json({ ok: false, error: message.slice(0, 180) });
  }
}
