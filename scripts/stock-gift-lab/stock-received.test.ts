import test from 'node:test'
import assert from 'node:assert/strict'
import {toEventSelector,padHex} from 'viem'
import {stockCredit,stockCreditUnits,incomingStocks,stockNotice,stockFeeHashes} from '../../api/pocket/base-stock-received.js'
const wallet='0x'+'1'.repeat(40),sender='0x'+'2'.repeat(40),hash='0x'+'3'.repeat(64),block='0x'+'4'.repeat(64)
const asset='0xb20000000000000000000078ee7ce2fe4908108c'
const topic=toEventSelector('Transfer(address,address,uint256)')
const log={topics:[topic,padHex(sender as any),padHex(wallet as any)],data:padHex('0x01'),transactionHash:hash,blockHash:block,address:asset}
test('matching incoming shares only, excludes purchases, unrelated transfers and reorgs',()=>{
 const read=(logs:any[])=>incomingStocks(wallet,hash,block,logs)
 assert.deepEqual(read([log,log]),[asset])
 for(const change of [{transactionHash:block},{blockHash:hash},{address:wallet},{removed:true},{data:padHex('0x00')},{topics:[topic,...log.topics.slice(1).reverse()]}])assert.deepEqual(read([{...log,...change}]),[])
 assert.deepEqual(read([log,{...log,address:sender,topics:[topic,...log.topics.slice(1).reverse()]}]),[])
 const notice=stockNotice({hash,address:wallet,asset,at:1})
 assert.equal(notice?.body,'You received NVIDIA shares.')
 assert.equal(notice?.eventId,stockNotice({hash,address:wallet,asset,at:2})?.eventId)
})

test('sender and recipient notifications are distinct and only verified fees match',()=>{
 const item={hash,address:sender,asset,at:1,sent:true}
 const notice=stockNotice(item)
 assert.equal(notice?.body,'You sent NVIDIA shares.')
 assert.notEqual(notice?.eventId,stockNotice({...item,sent:false})?.eventId)
 const sent={hash,owner:'me',fee:'3567',stage:'sent'}
 assert.deepEqual([...stockFeeHashes('me',{...sent,stage:'review',previous:[sent]})],[hash])
 for(const row of [{...sent,fee:'0'},{...sent,stage:'approval'},{...sent,owner:'other'}])assert.equal(stockFeeHashes('me',row).size,0)
})

test('credit uses exact block multiplier and excludes other logs',()=>{
 const inputs=stockCreditUnits(wallet,asset,hash,block,[log,{...log,removed:true},{...log,address:sender}])
 assert.equal(inputs.get(sender),1n)
 const credit=stockCredit(wallet,asset,hash,42,sender,355972n,2n*10n**18n)
 assert.equal(credit?.shares,'0.00711944')
 assert.equal(credit?.quantity,'0.00355972')
 assert.equal(stockCredit(wallet,asset,hash,42,sender,355972n,0n)?.shares,null)
})
