import assert from 'node:assert/strict'
import {inspectBitcoinOrder,settlementMint} from '../api/pocket/world-predictions.js'
import {verifiedWorldConversion} from '../api/pocket/world-cash-withdrawal.js'
async function test(){
  const usdc='EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v'
  const market={up:'yes',down:'no',closesAt:Date.now()/1000+60} as Parameters<typeof inspectBitcoinOrder>[0]
  const fetchBefore=globalThis.fetch, key=process.env.WORLD_API_KEY
  process.env.WORLD_API_KEY='offline'
  try{
    let mismatch=false
    globalThis.fetch=async input=>{
      const p=new URL(String(input)).searchParams
      return Response.json({inputMint:mismatch?usdc:p.get('inputMint'),outputMint:p.get('outputMint'),inAmount:p.get('amount'),minOutAmount:'1100000',outAmount:'1200000',executionMode:'sync'})
    }
    const buy=(side:'up'|'down')=>inspectBitcoinOrder(market,side,'1000000',undefined,undefined,0,'buy','CASH')
    for(const side of ['up','down'] as const){
      const q=await buy(side)
      assert.equal(q.inputMint,settlementMint)
      assert.equal(q.outputMint,market[side])
    }
    assert.equal((await inspectBitcoinOrder(market,'up','1000000')).inputMint,usdc)
    mismatch=true
    await assert.rejects(buy('up'),/no longer matches/)
    assert.ok(verifiedWorldConversion(100n,99n,100n,99n))
    assert.ok(!verifiedWorldConversion(100n,99n,100n,98n))
    assert.ok(!verifiedWorldConversion(100n,99n,101n,100n))
    assert.ok(!verifiedWorldConversion(100n,99n,-100n,-100n))
    console.log('PASS CASH orders, legacy USDC, wrong input token, minimum, overspend and reversed conversion')
  }finally{
    globalThis.fetch=fetchBefore
    if(key===undefined)delete process.env.WORLD_API_KEY
    else process.env.WORLD_API_KEY=key
  }
}
test().catch(error=>{console.error(error);process.exitCode=1})
