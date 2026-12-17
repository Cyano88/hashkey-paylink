import test from 'node:test'
import assert from 'node:assert/strict'
import {withBankFundingSource} from '../../api/pocket/gateway-bank-history.ts'

test('match both bank references without replacing the deposit with a fee estimate',()=>{
 const row={source:'bank-withdraw',providerReference:'one',bankOrderId:'provider',payer:'wallet',amount:'0.69',amountNgn:'1000'}
 const intent={ownerId:'a',kind:'bank_payout',metadata:{funding:'gateway-direct'},resourceId:'one',providerReference:'provider'}
 const match=(r,i)=>withBankFundingSource('a',[r],[i])[0]
 assert.deepEqual(match(row,intent),{...row,payer:'Pocket Cash'})
 for(const change of [{ownerId:'b'},{kind:'bill_purchase'},{metadata:{}},{resourceId:'two'},{providerReference:'another'}]){
  assert.equal(match(row,{...intent,...change}),row)
 }
 for(const source of ['bank-send','ngpos','bank-receive'])assert.equal(match({...row,source},intent).payer,'wallet')
})
