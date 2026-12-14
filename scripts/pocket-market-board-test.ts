import assert from 'node:assert/strict'
import {cryptoMarketBoard,cryptoMarketCards,currentBitcoinMarket,displayBitcoinMarket} from '../api/pocket/world-predictions.js'
process.env.WORLD_API_KEY='fixture'
const now=Math.floor(Date.now()/1000)
const event=(asset:string,status:string,start=now-60)=>({seriesTicker:'WX'+asset+'5M',markets:[{ticker:'WX'+asset+'5M-X',openTime:start,closeTime:start+300,status,rulesPrimary:'If the BTC/USD 60-second time-weighted average price at close is at least the BTC/USD 60-second time-weighted average price at open, then the market resolves to Yes.',yesSubTitle:'$100',yesAsk:'0.4',noAsk:'0.6',accounts:{CASHx9KJUStyftLFWGvEVf59SGeG9sh5FfcnZMVPCASH:{yesMint:'11111111111111111111111111111111',noMint:'So11111111111111111111111111111111111111112'}}}]})
globalThis.fetch=async()=>Response.json({events:[event('BTC','inactive'),event('SOL','active'),event('HYPE','initialized'),event('XRP','inactive',now-310),event('ETH','active',now+120)]})
const b=await cryptoMarketBoard()
assert.deepEqual(b.paused.map(c=>[c.asset,c.yesAsk,c.noAsk]),[['BTC',null,null]])
assert.deepEqual((await cryptoMarketCards()).map(c=>c.asset),['SOL'])
await assert.rejects(currentBitcoinMarket('WXBTC5M'),{status:409})
const detail=await displayBitcoinMarket('WXBTC5M')
assert.ok('paused' in detail && detail.paused)
assert.equal(detail.yesAsk,null)
console.log('PASS inactive visible separately, no odds, no order, expired and future excluded')
