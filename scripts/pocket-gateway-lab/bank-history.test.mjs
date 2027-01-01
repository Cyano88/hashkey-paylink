import test from 'node:test'
import assert from 'node:assert/strict'
import {withBankFundingSource} from '../../api/pocket/gateway-bank-history.ts'

test('confirmed charges are joined only to settled owner-matched payments',()=>{
 const row={source:'bank-withdraw',providerReference:'one',bankOrderId:'provider',amount:'0.71',bankSettlementStatus:'settled'}
 const metadata={funding:'gateway-direct',bankPrincipal:'687905',bankGatewayFee:'55000'}
 const intent={ownerId:'a',kind:'bank_payout',metadata,resourceId:'one',providerReference:'provider'}
 const match=(r,i)=>withBankFundingSource('a',[r],[i])[0]
 assert.deepEqual(match(row,intent),{...row,payer:'Pocket Cash',bankCashFee:'0.077095',bankCashDebit:'0.765'})
 for(const bankGatewayFee of [undefined,'-1','0.02',''])assert.equal(match(row,{...intent,metadata:{...metadata,bankGatewayFee}}).bankCashDebit,undefined)
 for(const bankSettlementStatus of ['pending','refunded'])assert.equal(match({...row,bankSettlementStatus},intent).bankCashFee,undefined)
})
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
