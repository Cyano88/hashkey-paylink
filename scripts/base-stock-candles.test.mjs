import test from 'node:test'
import assert from 'node:assert/strict'
import {parseStockCandles} from '../api/pocket/base-stock-history.ts'

const now=1700000000000, address='0x'+'1'.repeat(40)
const parse=rows=>parseStockCandles({meta:{base:{address}},data:{attributes:{ohlcv_list:rows}}},address,'1D',now).points
test('chronological candles preserve the line price and exclude future trades',()=>{
 assert.deepEqual(parse([[1700000001,3,5,2,4],[1700000000,4,5,2,3],[1699999700,2,5,1,4]]),[
  {time:1699999700000,open:2,high:5,low:1,usd:4},
  {time:1700000000000,open:4,high:5,low:2,usd:3}
 ])
})
test('a valid close with an invalid wick stays line-only',()=>{
 for(const row of [[4,3,1,2],[3,5,3,2],[3,5,0,2],[3,NaN,1,2],[null,4,1,2]]){
  assert.deepEqual(parse([[1700000000,...row]]),[{time:now,usd:2}])
 }
})

test('volume is optional, with genuine zero distinct from missing',()=>{
 const read=v=>parse([[1700000000,2,4,1,3,v]])[0].volume
 assert.equal(read(0),0)
 assert.equal(read(3.25),3.25)
 for(const v of [-1,NaN,Infinity,null,undefined,'1'])assert.equal(read(v),undefined)
})
