import {test} from 'node:test'
import assert from 'node:assert/strict'
import {billActivityRow} from './activity.js'

const row = (extra: object) => billActivityRow({
  id: 'test', txHash: 'tx', state: 'delivered', phone: '00000000000', category: 'airtime',
  amountUsdc: '1.005', platformFeeUsdc: '0.005', ...extra
} as Parameters<typeof billActivityRow>[0], { enabled: false, treasuryAddress: '' })!

test('Pocket Cash bill includes Gateway fee once in debit and combined Fee', () => {
  const paid = row({serviceCash: {}, cashFeeUsdc: '0.000001'})
  assert.equal(paid.amount, '1.005001')
  assert.equal(paid.feeAmount, '0.005001')
  assert.equal(paid.assetSymbol, 'USD')
  assert.equal(row({serviceCash: {}}).amount, '1.005')
})
test('wallet bills preserve paid token and original fee', () => {
  const paid = row({paymentAmountUsdc: '1.01', asset: 'USDT'})
  assert.equal(paid.amount, '1.01')
  assert.equal(paid.feeAmount, '0.005')
  assert.equal(paid.assetSymbol, 'USDT')
})

import {pendingServiceStatus,serviceDetails} from './gateway-service-payment.js'
test('fee visibility cannot release a pending payment or permit retry',async()=>{
  const item = {id:'test',ownerId:'owner',amountUsdc:'0.068539',state:'awaiting_payment',payerWallet:'0x1',treasuryAddress:'0x2',quoteExpiresAt:123} as Parameters<typeof billActivityRow>[0]
  const service={kind:'bill' as const,item}
  const {revision}=serviceDetails(service)
  item.serviceCash={revision} as NonNullable<typeof item.serviceCash>
  const status=(rows:object[])=>pendingServiceStatus(service,(async()=>({rows})) as never)
  assert.deepEqual(await status([{fee:'55324'}]),{unsent:false,fee:'55324'})
  assert.deepEqual(await status([{fee:null}]),{unsent:false,fee:undefined})
  assert.deepEqual(await status([{fee:'bad'}]),{unsent:false,fee:undefined})
  assert.deepEqual(await status([]),{unsent:true,fee:undefined})
  const paid=row({amountUsdc:'0.068539',platformFeeUsdc:'0.00017',serviceCash:{},cashFeeUsdc:'0.055324'})
  assert.equal(paid.amount,'0.123863')
  assert.equal(paid.feeAmount,'0.055494')
})

test('Pocket Cash keeps the refund separate from the full debit', () => {
  const paid = {amountUsdc:'0.068539', platformFeeUsdc:'0.00017', serviceCash:{}, cashFeeUsdc:'0.055324'}
  assert.equal(row(paid).refundAmount,undefined)
  const refund=row({...paid,state:'refunded'})
  assert.equal(refund.amount,'0.123863')
  assert.equal(refund.refundAmount,'0.068539')
})
