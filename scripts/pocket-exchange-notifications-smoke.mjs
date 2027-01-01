import {pocketExchangeNotification} from '../src/pocket/lib/pocketExchangeNotification.ts'
import assert from 'node:assert/strict'
import {pocketMoneyNotification as notice} from '../src/pocket/lib/pocketMoneyNotification.ts'
const networks={arc:'Arc',ethereum:'Ethereum',base:'Base',arbitrum:'Arbitrum',polygon:'Polygon',solana:'Solana',xlayer:'X Layer'}
for(const [chain,label] of Object.entries(networks))for(const assetSymbol of ['USDC','USDT']){
 const row={eventId:'swap-1',source:'wallet-swap',chain,assetSymbol,amount:'0.5',contextLabel:`0.5 ${assetSymbol} to 0.000512345678 SOL`,txHash:'verified',ts:1,paycrestStatus:'completed'}
 const n=notice(row);assert.equal(n.title,'Converted');assert.equal(n.body,`0.5 ${assetSymbol} converted to 0.000512346 SOL on ${label}.`);assert.ok(!n.body.includes('undefined'));assert.equal(n.eventId,notice({...row}).eventId)
 for(const status of ['processing','pending','submitted','confirmed','awaiting_approval','needs_attention'])assert.equal(notice({...row,paycrestStatus:status}),null)
 const failed=notice({...row,paycrestStatus:'failed'});assert.equal(failed.title,'Conversion failed');assert.ok(!failed.body.includes('SOL'));assert.ok(!failed.body.includes('completed. 0.'))
 for(const contextLabel of ['0.5 USDT to undefined SOL','0.6 USDT to 0.005 SOL','0.5 BAD to 0.005 SOL'])assert.equal(notice({...row,contextLabel}).body,`Your conversion on ${label} completed.`)
 assert.equal(notice({...row,txHash:''}),null);assert.equal(notice({...row,fundingParent:'bill:1'}),null)
 for(const destination of Object.keys(networks).filter(n=>n!==chain)){
  const bridge={...row,source:'wallet-bridge',destination};assert.match(notice(bridge).body,new RegExp(`from ${label} to ${networks[destination]}`));assert.equal(notice({...bridge,paycrestStatus:'confirmed'}),null);assert.equal(notice({...bridge,paycrestStatus:'processing'}),null);assert.equal(notice({...bridge,paycrestStatus:'failed'}).title,'Conversion failed');assert.match(notice({...bridge,paycrestStatus:'refunded',refundAsset:assetSymbol,refundAmount:'0.49',refundNetwork:chain}).body,new RegExp(`0.49 ${assetSymbol} returned to your ${label}`));
 }
}
console.log('PASS all seven networks, both stablecoins, bridge routes, precise output display, malformed context, status gates, refunds, stable dedup IDs and silent funding')

const cashRow={eventId:'pocket-bridge:cash',source:'wallet-bridge',chain:'arc',destination:'base',assetSymbol:'USDC',amount:'0.5',txHash:'0xcash',paycrestStatus:'completed',activityLabel:'Cash funding',ts:1}
assert.equal(pocketExchangeNotification(cashRow),null)
assert.equal(pocketExchangeNotification({...cashRow,paycrestStatus:'processing'}),null)
assert.equal(pocketExchangeNotification({...cashRow,activityLabel:'USDC bridge'}).title,'Converted')

for(const chain of ['arc','arbitrum','ethereum','polygon','solana','bsc','xlayer']){
 const cash={...cashRow,chain,cashFunding:true,cashReceivedAmount:'0.478321',amount:'0.5'}
 const n=notice(cash);assert.equal(n.title,'Cash added');assert.equal(Number(n.cashCredit),0.478321);assert.equal(n.body,'Your cash balance was topped up.');assert.equal(n.eventId,notice(cash).eventId)
 assert.equal(notice({...cash,cashReceivedAmount:undefined}),null,'Never substitute the amount paid for the received amount')
 assert.equal(notice({...cash,assetSymbol:'USDT'}),null,'Intermediate USDT delivery stays silent')
 assert.equal(notice({...cash,assetSymbol:'USDT',paycrestStatus:'failed'}).title,'Cash funding failed')
 assert.equal(notice({...cash,paycrestStatus:'refunded'}).title,'Cash funding refunded')
 assert.equal(notice({...cash,paycrestStatus:'cancelled',txHash:''}),null)
 assert.equal(notice({...cash,cashFunding:undefined,cashReceivedAmount:undefined,activityLabel:'USDC bridge'}).title,'Converted')
}
const conversion={...cashRow,eventId:'pocket-cash-conversion:final',source:'wallet-swap',chain:'base',destination:'Cash balance',assetSymbol:'USDT',amount:'1',contextLabel:'1 USDT to 0.99 USDC'}
assert.equal(Number(notice(conversion).cashCredit),0.99);assert.equal(notice(conversion).body,'Your cash balance was topped up.')
console.log('PASS Cash pushes: verified received amount, silent USDT intermediate legs, final conversion, refunds, cancellations and ordinary bridge isolation')

const cross={eventId:'cross',source:'wallet-bridge',chain:'base',destination:'arbitrum',assetSymbol:'USDC',destinationAsset:'USDT',amount:'0.2',receivedAmount:'0.177184',destinationTxHash:'delivery',txHash:'source',paycrestStatus:'completed',ts:1};
assert.equal(notice(cross).body,'0.177184 USDT received on Arbitrum.');
assert.equal(notice({...cross,paycrestStatus:'processing'}),null);
assert.equal(notice({...cross,receivedAmount:undefined}),null);
assert.equal(notice({...cross,destinationTxHash:undefined}),null);

const baseTopUp={...conversion,eventId:'pocket-native-swap:cash-test',amount:'0.000309',assetSymbol:'ETH',destinationAsset:'USDC',receivedAmount:'0.521931',cashFunding:true}
assert.equal(Number(notice(baseTopUp).cashCredit),0.521931);assert.equal(notice(baseTopUp).body,'Your cash balance was topped up.')
assert.equal(notice({...baseTopUp,receivedAmount:undefined}),null)
assert.equal(notice({...baseTopUp,paycrestStatus:'processing'}),null)
assert.equal(notice({...baseTopUp,cashFunding:false}).title,'Converted')
assert.equal(Number(notice({...baseTopUp,receivedAmount:'0.004'}).cashCredit),0.004);assert.equal(notice({...baseTopUp,receivedAmount:'0.004'}).body,'Your cash balance was topped up.')
assert.equal(notice({...baseTopUp,paycrestStatus:'failed'}).title,'Cash funding failed')
assert.equal(notice({...baseTopUp,eventId:'operation:local',destination:'USDC'}),null)

const q={purpose:'cash',rail:'cross',source:'arc',destination:'base',destinationAsset:'USDC'}
const {pocketCashDelivery}=await import('../src/pocket/lib/pocketCashDelivery.ts')
const observed={txHash:'source',destinationTxHash:'destination',amountOut:'0.876518',deliveryObserved:true}
assert.equal(pocketCashDelivery(q,observed,'pending'),'0.876518')
for(const missing of ['txHash','destinationTxHash','amountOut','deliveryObserved'])assert.equal(pocketCashDelivery(q,{...observed,[missing]:undefined},'pending'),undefined)
assert.equal(pocketCashDelivery({...q,destinationAsset:'USDT'},observed,'pending'),undefined)
assert.equal(pocketCashDelivery(q,observed,'refunded'),undefined)
const direct={...cashRow,eventId:'pocket-cross-bridge:id',source:'wallet-bridge',chain:'celo',assetSymbol:'USDT',cashFunding:true,destinationAsset:'USDC',destinationTxHash:'destination',cashReceivedAmount:'0.876518'}
assert.equal(Number(notice(direct).cashCredit),0.876518);assert.equal(notice(direct).body,'Your cash balance was topped up.')
assert.equal(notice(direct).eventId,notice({...direct,statusUpdatedAt:101}).eventId)

const converted=notice({eventId:'pocket-native-swap:eth-test',source:'wallet-swap',activityLabel:'Token swap',chain:'base',assetSymbol:'ETH',amount:'0.000669983',receivedAmount:'1.050943',destinationAsset:'USDC',txHash:'verified',ts:1,paycrestStatus:'completed'})
assert.equal(converted.title,'Converted')
assert.equal(converted.body,'0.000669983 ETH converted to 1.05094 USDC on Base.')
assert.equal(converted.path,'/activity?receipt=pocket-native-swap%3Aeth-test')

const arcCredit=notice({source:'wallet-bridge',eventId:'pocket-cross-bridge:test',chain:'base',destination:'arc',assetSymbol:'USDC',destinationAsset:'USDC',amount:'1.051091',receivedAmount:'1.028106',txHash:'source',destinationTxHash:'destination',paycrestStatus:'completed',ts:1})
assert.equal(arcCredit.title,'Converted')
assert.equal(arcCredit.body,'1.028106 USDC received on Arc.')
assert.equal(arcCredit.path,'/activity?receipt=pocket-cross-bridge%3Atest')
