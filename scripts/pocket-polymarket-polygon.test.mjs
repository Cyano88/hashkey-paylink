import test from 'node:test'
import assert from 'node:assert/strict'
import {encodeEventTopics,encodeAbiParameters,erc20Abi,zeroAddress,decodeFunctionData} from 'viem'
import {polygonPredict as p,polygonCalls} from '../src/pocket/lib/polygonPredict.ts'
import {polygonSettlement} from '../api/pocket/polymarket-polygon.ts'
import {fundingBatch} from '../api/pocket/polymarket-funding.ts'
import {marketEvents,mergeMarketEvents} from '../api/pocket/polymarket-activity.ts'
import {requestValid} from '../api/pocket/polymarket-transfer.ts'
const wallet='0x'+'11'.repeat(20),market='0x'+'22'.repeat(20),tx='0x'+'34'.repeat(32)
const pool='0xD36ec33c8bed5a9F7B6630855f1533455b98a418'
const terms={wallet,market,amount:'5000000',minimumUnits:'4994000',expires:Date.now()+90000,polygon:true}
const log=(address,from,to,n)=>({address,topics:encodeEventTopics({abi:erc20Abi,eventName:'Transfer',args:{from,to}}),data:encodeAbiParameters([{type:'uint256'}],[n])})
test('Polygon batches bind wallet, limits and approval cleanup',()=>{
 const a=polygonCalls(true,terms),b=polygonCalls(false,terms)
 assert.deepEqual(a.map(c=>c.target),[p.usdc,p.router,p.usdc,p.bridged,p.on])
 assert.deepEqual(b.map(c=>c.target),[p.cash,p.off,p.bridged,p.router])
 assert.equal(decodeFunctionData({abi:erc20Abi,data:a[2].data}).args[1],0n)
 assert.ok(fundingBatch(terms).includes(a[4].data.slice(2)))
 assert.ok(b[3].data.includes(wallet.slice(2)))
 for(const bad of [{wallet:market},{market:zeroAddress},{minimumUnits:'4950000'},{amount:'999999',minimumUnits:'999998'}])assert.throws(()=>polygonCalls(true,{...terms,...bad}))
})
for(const fund of [true,false])test('Polygon settlement '+(fund?'fund':'withdraw'),()=>{
 const a=fund?log(p.usdc,wallet,pool,4999000n):log(p.usdc,pool,wallet,4999000n)
 const b=fund?log(p.cash,zeroAddress,market,4994000n):log(p.cash,market,p.cash,5000000n)
 const verify=(logs,extra={})=>polygonSettlement(fund,terms,tx,{status:'success',transactionHash:tx,logs,...extra})
 assert.deepEqual(verify([a,b]),fund?{credited:'4994000',debited:'4999000'}:{credited:'4999000',debited:'5000000'})
 for(const logs of [[a],[b],[a,a,b],[a,b,b],[a,{...b,removed:true}],[log(p.usdc,market,pool,4999000n),b],[fund?log(p.usdc,wallet,pool,5000001n):log(p.usdc,pool,wallet,4993999n),b]])assert.throws(()=>verify(logs))
 assert.throws(()=>verify([a,b],{status:'reverted'}))
 assert.throws(()=>verify([a,b],{transactionHash:'0x'+'12'.repeat(32)}))
 const journal={current:{...terms,polygonWallet:wallet,state:'credited',source:tx,destination:tx,creditedAt:Date.now(),...verify([a,b])}}
 const ev=fund?marketEvents(journal):marketEvents(undefined,journal)
 assert.equal(ev.rows[0].chain,'polygon')
 assert.equal(ev.rows[0].marketTransfer.amountUnits,verify([a,b]).debited)
 assert.equal(mergeMarketEvents([{chain:'polygon',assetSymbol:'USDC',source:'wallet-transfer',txHash:tx}],ev).length,1)
})
test('Only the server chooses the wallet',()=>{
 const x={action:'review',direction:'fund',amount:'5000000'}
 assert.ok(requestValid(x)&&requestValid({...x,rail:'polygon'}))
 assert.ok(!requestValid({...x,rail:'polygon',wallet})&&!requestValid({...x,rail:'other'}))
})
import {createFunding} from '../api/pocket/polymarket-funding.ts'
import {withdrawals} from '../api/pocket/polymarket-withdraw.ts'
import {generatePrivateKey,privateKeyToAccount} from 'viem/accounts'
test('Circle funding waits for settlement and persists actual debit once',async()=>{
 let db={current:{...terms,id:'trial',state:'approval',walletId:'polygon',challenge:'challenge',estimate:'4994000'},history:[]}
 let now=Date.now(),reads=0
 const funding=createFunding({now:()=>now,read:async()=>db,update:async(_,fn)=>db=fn(db),
  inspect:async session=>{assert.equal(session.chain,'polygon');return {txHash:tx}},
  receipt:async leg=>{
   assert.equal(leg,'credit')
   if(!reads++)return undefined
   return {time:now,receipt:{transactionHash:tx,status:'success',logs:[log(p.usdc,wallet,pool,4999000n),log(p.cash,zeroAddress,market,4994000n)]}}
  }})
 assert.equal((await funding.status('user','token')).state,'approval')
 now+=6000
 const result=await funding.status('user','token')
 assert.equal(result.state,'credited')
 assert.equal(result.debitedUnits,'4999000')
 assert.equal((await funding.status('user','token')).creditedUnits,'4994000')
 assert.equal(reads,2)
})
test('Withdrawal binds signer, destination, deadline and settlement without bridge',async()=>{
 const signer=privateKeyToAccount(generatePrivateKey())
 const account={owner:signer.address,market,base:'0x'+'77'.repeat(20),polygonWallet:wallet}
 let now=Date.now(),db={current:{...account,...terms,id:'trial',state:'review',estimate:'4999000'},history:[]},sends=0
 const withdraw=withdrawals({now:()=>now,read:async()=>db,update:async(_,fn)=>db=fn(db),approve:async()=>true,balance:async()=>'5000000',nonce:async()=>'12',
  prepare:async body=>async()=>{assert.deepEqual(JSON.parse(body).depositWalletParams.calls,polygonCalls(false,terms));sends++;return {transactionID:'relay'}},
  lookup:async()=>[{state:'STATE_CONFIRMED',transactionHash:tx,transactionID:'relay'}],
  receipt:async()=>({time:now,receipt:{transactionHash:tx,status:'success',logs:[log(p.usdc,pool,wallet,4999000n),log(p.cash,market,p.cash,5000000n)]}})})
 await assert.rejects(withdraw.authorize('user',{...account,polygonWallet:account.base},'trial','proof'))
 const r=await withdraw.authorize('user',account,'trial','proof')
 assert.equal(r.target,wallet)
 assert.equal(r.typedData.message.deadline,String(Math.floor(terms.expires/1000)))
 const sig=await signer.signTypedData(r.typedData)
 assert.equal((await withdraw.submit('user',account,'trial',sig)).state,'submitted')
 await assert.rejects(withdraw.submit('user',account,'trial',sig))
 now+=30000
 const result=await withdraw.status('user',account,'trial')
 assert.equal(result.state,'credited')
 assert.equal(result.creditedUnits,'4999000')
 assert.equal(sends,1)
})
import {marketTransfer,polygonTestWallet} from '../api/pocket/polymarket-transfer.ts'
test('Other accounts cannot opt in by setting the rail or enabling a global flag',async()=>{
 const before=process.env.POCKET_PREDICT_POLYGON
 try{
  process.env.POCKET_PREDICT_POLYGON='true'
  assert.equal(polygonTestWallet(wallet),false)
  for(const request of [{action:'balances'},{action:'review',amount:'5000000'}]){
   await assert.rejects(marketTransfer('other',{market,base:wallet,owner:market},{direction:'fund',rail:'polygon',...request},'',''),/Polygon unavailable/)
  }
 }finally{if(before===undefined)delete process.env.POCKET_PREDICT_POLYGON;else process.env.POCKET_PREDICT_POLYGON=before}
})
