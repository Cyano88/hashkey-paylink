import {test} from 'node:test'
import assert from 'node:assert/strict'
import {baseTradeActivity} from '../api/pocket/base-stock-portfolio.ts'
import {baseStocks} from '../api/pocket/base-stock-assets.ts'
const wallet='0x'+'1'.repeat(40)
const link=async()=>({privyUserId:'me',chain:'base',purpose:'payment',circleBlockchain:'BASE',circleWalletId:'w',circleWalletAddress:wallet})
const meta={network:'base',walletId:'w',walletAddress:wallet,symbol:'NVDAc',stockAddress:baseStocks.NVDAc.address,
 platformFeeUsdcUnits:'3000',side:'buy',txHash:'0x'+'a'.repeat(64),filledStockUnits:'440',settledUsdcUnits:'1050000',settledAt:'1700000000000'}
const row={ownerId:'me',action:'wallet.base-stock',status:'completed',metadata:meta}
test('Only the current wallet and settled trades, newest first, deduplicated and projected',async()=>{
 const wrong=[{walletId:'other'},{walletAddress:'other'},{network:'arc'},{stockAddress:'other'},{symbol:'bad'},{side:'swap'},{settledAt:'0'},{settledUsdcUnits:'-1'}]
 const result=await baseTradeActivity('me',{link,actions:async(...args)=>{
   assert.deepEqual(args,['me',500,'wallet.base-stock',false])
   return [...wrong.map(m=>({...row,metadata:{...meta,...m}})),{...row,ownerId:'other'},{...row,status:'submitted'},
    {...row,action:'wallet.other'},row,row,{...row,metadata:{...meta,side:'sell',txHash:'0x'+'b'.repeat(64),settledAt:'1710000000000'}}]
 },holdings:assert.fail,prices:assert.fail,ratios:async()=>new Map([[meta.stockAddress,2n*10n**18n]])})
 const common={fee:'0.003',quantity:'0.0000044',shares:'0.0000088'}
 assert.deepEqual(result,{trades:[{symbol:'NVDAc',side:'sell',...common,txHash:'0x'+'b'.repeat(64),amount:'1.05',at:1710000000000},{symbol:'NVDAc',side:'buy',...common,txHash:meta.txHash,amount:'1.05',at:1700000000000}]})
})
test('Reject mismatched owner before history read',async()=>{
 await assert.rejects(baseTradeActivity('other',{link,actions:assert.fail}),/Invalid Base wallet/)
 assert.deepEqual(await baseTradeActivity('me',{link:async()=>null,actions:assert.fail}),{trades:[]})
})
test('Journal outage is not an empty portfolio',async()=>{
 await assert.rejects(baseTradeActivity('me',{link,actions:async()=>{throw Error('offline')}}),/offline/)
})

test('Keep the exact receipt if share metadata or fee is missing',async()=>{
 const {trades}=await baseTradeActivity('me',{link,actions:async()=>[{...row,metadata:{...meta,platformFeeUsdcUnits:undefined}}],ratios:async()=>{throw Error('offline')}})
 assert.equal(trades[0].shares,null)
 assert.equal(trades[0].quantity,'0.0000044')
 assert.equal(trades[0].fee,null)
})
