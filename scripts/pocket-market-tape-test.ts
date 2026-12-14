import assert from 'node:assert/strict'
import {marketTape} from '../api/pocket/market-tape.js'
import {predictionBoard,cryptoMarketBoard,currentBitcoinMarket} from '../api/pocket/world-predictions.js'
process.env.WORLD_API_KEY='fixture'
process.env.COINGECKO_PRO_API_KEY='fixture'
const now=Math.floor(Date.now()/1000)
const tick={usd:42,usd_24h_change:0,last_updated_at:now}
let calls=0
const quotes=async()=>{calls++;return Response.json({bitcoin:tick,solana:{...tick,usd_24h_change:-1},ethereum:{...tick,last_updated_at:now-200},hyperliquid:{...tick,usd:0},ripple:{...tick,usd_24h_change:null},ant:tick})}
const [tape]=await Promise.all([marketTape(quotes),marketTape(quotes)])
assert.equal(calls,1)
assert.deepEqual(tape.map(q=>q.asset),['BTC','SOL'])
const rules={template:'If the {source} price at close is at least the {source} price at open, then the market resolves to Yes.',tokens:{source:{type:'string',value:'Chainlink ANT/USD 60-second time-weighted average'}}}
const ant={title:'Anthropic price up in the next 5 minutes',rulesPrimary:rules,ticker:'WXANT5M-X',openTime:now-30,closeTime:now+270,status:'active',yesSubTitle:'Price to beat: $127.27',accounts:{CASHx9KJUStyftLFWGvEVf59SGeG9sh5FfcnZMVPCASH:{yesMint:'11111111111111111111111111111111',noMint:'So11111111111111111111111111111111111111112'}}}
const mock=(code:string,title:string)=>({seriesTicker:'WX'+code+'5M',category:code==='ZEC'?'crypto':'finance',markets:[{...ant,title:title+' price up in the next 5 minutes',ticker:'WX'+code+'5M-X',rulesPrimary:{...rules,tokens:{source:{type:'string',value:'Chainlink '+code+'/USD 60-second time-weighted average'}}}}]})
const nv=mock('NVDA','NVIDIA'),zec=mock('ZEC','ZEC')
globalThis.fetch=async()=>Response.json({events:[nv,zec,{seriesTicker:'WXANT5M',category:'finance',markets:[ant]}]})
assert.equal((await cryptoMarketBoard()).cards.length,0)
assert.equal((await predictionBoard()).cards[0].asset,'ANT')
assert.match((await currentBitcoinMarket('WXANT5M')).rules,/ANT\/USD/)
await assert.rejects(currentBitcoinMarket('WXANT15M'),{status:400})
assert.deepEqual((await predictionBoard(true)).cards.map(c=>c.asset).sort(),['ANT','NVDA','ZEC'])
assert.deepEqual((await predictionBoard()).cards.map(c=>c.asset),['ANT'])
for(const code of ['NVDA','ZEC']){
  assert.match((await currentBitcoinMarket('WX'+code+'5M')).rules,new RegExp(code+'/USD'))
  await assert.rejects(currentBitcoinMarket('WX'+code+'15M'),{status:400})
}
nv.markets[0].rulesPrimary.tokens.source.value='Chainlink ANT/USD 60-second time-weighted average'
await assert.rejects(currentBitcoinMarket('WXNVDA5M'),{status:409})
zec.markets[0].title='Wrong token'
await assert.rejects(currentBitcoinMarket('WXZEC5M'),{status:409})
ant.title='Unrelated token'
await assert.rejects(currentBitcoinMarket('WXANT5M'),{status:409})
console.log('PASS shared tape, invalid data, exact World series, equity identity and legacy isolation')
