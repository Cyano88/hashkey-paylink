import assert from 'node:assert/strict'
import {yearContract} from '../api/pocket/year-contract.js'
import {currentBitcoinMarket,yearBoard,displayBitcoinMarket,equityHistory} from '../api/pocket/world-predictions.js'
process.env.WORLD_API_KEY='fixture'
const closeTime=1798750800
Date.now=()=>1797267500000
const yesMint='11111111111111111111111111111111',noMint='So11111111111111111111111111111111111111112'
const fixture=(lo:number)=>{
 const ticker='WXSPX-26YE-'+lo
 const c=yearContract(ticker)!
 return {marketType:'binary',eventTicker:'WXSPX-26YE',ticker,title:c.title,status:'active',openTime:1784246400,closeTime,yesSubTitle:'Yes',noSubTitle:'No',yesAsk:'0.25',noAsk:null,
 rulesPrimary:{template:'Resolves YES if the value of the {index} at {closeTime} is {range}; otherwise resolves NO.',tokens:{index:{type:'string',value:'S&P 500 Index'},closeTime:{type:'timestamp',value:closeTime},range:{type:'string',value:c.range}}},
 rulesSecondary:{template:'Index close',tokens:{}},accounts:{CASHx9KJUStyftLFWGvEVf59SGeG9sh5FfcnZMVPCASH:{yesMint,noMint}}}
}
const wrong=fixture(7400);wrong.title='Different range'
const mismatch=fixture(7600);mismatch.rulesPrimary.tokens.range.value='between 7000 and 7200'
let calls=0
globalThis.fetch=async input=>{
 const url=new URL(String(input))
 if(url.pathname.includes('percentage-history'))return Response.json({yesMint:noMint,noMint:yesMint,points:[{ts:1797267400,percentage:.22}]})
 calls++
 return Response.json({events:[{ticker:'WXSPX-26YE',seriesTicker:'WXSPX',category:'finance',markets:[fixture(7000),fixture(7200),wrong,mismatch]}]})
}
assert.equal(yearContract('WXSPX-26YE-7100'),undefined)
assert.equal(yearContract('WXNDX-26YE-27000')?.title,'27,000 to 27,499.99')
assert.equal(yearContract('WXBTCYR-26HIGH-A100K')?.range,'above $99,999.99')
assert.deepEqual((await yearBoard()).cards.map(c=>c.ticker),['WXSPX-26YE-7000','WXSPX-26YE-7200'])
for(const bad of [undefined,'WXSPX-26YE-9999','WXNDX-26YE-27000','WXSPX-26YE-7400','WXSPX-26YE-7600'])await assert.rejects(currentBitcoinMarket('WXSPX',bad))
const selected=await currentBitcoinMarket('WXSPX','WXSPX-26YE-7200')
assert.equal(selected.ticker,'WXSPX-26YE-7200')
assert.equal(selected.noAsk,null)
assert.deepEqual(await equityHistory(selected),[])
assert.equal(calls,4)
Date.now=()=>closeTime*1000
assert.equal((await yearBoard()).cards.length,0)
await assert.rejects(displayBitcoinMarket('WXSPX','WXSPX-26YE-7200'))
console.log('PASS exact range, category and rule validation, missing side, quote identity, history mints, expiry and cache')
