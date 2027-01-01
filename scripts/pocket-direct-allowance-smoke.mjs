import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {build} from 'esbuild'
const file=readFileSync('api/ng-pos.ts','utf8')
const start=file.indexOf("if (action === 'createOfframpOrder')")
const end=file.indexOf("if (action === 'createBankSendOrder')",start)
assert(start>0&&end>start)
const contents=`
import {reservePocketBankAllowance} from './api/pocket/transfer-allowance'
import {pocketFiatCurrency} from './src/pocket/lib/pocketFiatCorridors'
export async function run(test){
 const review=test.warm!==undefined?{gatewayDirect:test.direct,identity:{userId:'test'},mark:()=>{},quote:Promise.resolve(test.warm)}:undefined,action='createOfframpOrder',req={},body={intent_id:'test',refund_address:'wallet',payer_name:'Test',ensure_payable:true}
 const res={json:x=>x,status:code=>({json:x=>({code,...x})})}, cleanText=(x,y)=>x||y,isAddress=()=>true
 const source='bank-withdraw',merchant={merchant_id:'m',country:test.country||'NG',encrypted_bank_details:'fixture',source}
 const intent={merchant_id:'m',source,amount_ngn:test.amount||'2000.00',estimated_amount_usdc:'',source_token:'USDC',expires_at:new Date(Date.now()+120000)}
 const baseStablecoin=x=>x,readStore=()=>({merchants:{m:merchant},intents:{test:intent}})
 const getPaycrestPosOrder=()=>test.saved,isPosRetired=()=>false,verifiedPrivyUser=()=>({userId:'test'}),requirePocketBasicKyc=()=>{}
 const readBankQuote=()=>{test.rates++;const scale=test.country==='UG'?1:100
 const band=Number(test.band??1),minimum=Math.ceil(band*test.rate*scale-1e-9)/scale
 return {bankMinimumFiat:merchant.country==='NG'?Math.max(1000,band>1?minimum:0):minimum,bankMinimum:String(band),rate:test.rate,expiresAt:Date.now()+20000,stale:test.stale}},decryptBankDetails=()=>({}),resolvePaycrestInstitutionCode=()=>'fixture'
 const syncOwnedPosExecution=()=>null,schedulePaycrestOrderReconciliation=()=>{test.scans++},reconcilePaycrestOrderPayment=async()=>null
 const createPaycrestOfframpOrder=()=>{test.orders++;return {source,amount_usdc:test.debit}}
 ${file.slice(start,end)}
}`
const stubs={
 'render-durable-store.js':'export const readDurableJson=async()=>undefined,mutateDurableJson=()=>{throw Error("unexpected reservation")}',
 'kyc-level.js':'export const readPocketKycLevel=async()=>({level:"basic"})',
 'spending-limits.js':'export const readPocketBankPayoutLimit=async()=>({maxUsdc:1000})',
 'paycrest-pos.js':'export const getDurablePaycrestPosOrders=async()=>[],getPaycrestPosOrder=()=>null'
}
const bundle=await build({stdin:{contents,resolveDir:process.cwd(),loader:'ts'},bundle:true,platform:'node',format:'esm',write:false,plugins:[{name:'offline',setup(b){
 b.onResolve({filter:/.*/},a=>{const key=a.path.split('/').at(-1);if(stubs[key])return {namespace:'stub',path:key}})
 b.onLoad({filter:/.*/,namespace:'stub'},a=>({contents:stubs[a.path]}))
}}]})
const {run}=await import('data:text/javascript;base64,'+Buffer.from(bundle.outputFiles[0].contents).toString('base64'))
const fixture=()=>({orders:0,rates:0,rate:1470,debit:'0.695'})
const fresh={currency:'NGN',asset:'USDC',rate:1470,bankMinimumFiat:1000,expiresAt:Date.now()+30000}
for(const direct of [true,false]){
 const test={...fixture(),direct,warm:fresh,scans:0}
 assert.equal((await run(test)).ok,true)
 assert.equal(test.scans,direct?0:1)
}
for(const change of [{},{currency:'KES'},{asset:'USDT'},{expiresAt:0},{stale:true}]){
 const test={...fixture(),warm:{...fresh,...change}}
 assert.equal((await run(test)).ok,true)
 assert.equal(test.rates,Object.keys(change).length?1:0)
 assert.equal(test.orders,1)
}
const first=fixture()
assert.equal((await run(first)).ok,true)
assert.equal(first.orders,1)
const retry={...fixture(),saved:{source:'bank-withdraw',amount_usdc:'0.695',status:'initiated',valid_until:new Date(Date.now()+180000).toISOString()}}
assert.equal((await run(retry)).ok,true)
assert.equal(retry.rates+retry.orders,0)
const high={...fixture(),rate:10}
await assert.rejects(run(high),{code:'KYC_ADVANCED_REQUIRED'})
assert.equal(high.orders,0)
await assert.rejects(run({...fixture(),debit:'50.000001'}),{code:'KYC_ADVANCED_REQUIRED'})
await assert.rejects(run({...fixture(),debit:''}),{code:'KYC_LIMIT_UNAVAILABLE'})
assert.equal((await run({...fixture(),rate:0})).code,503)
assert.equal((await run({...fixture(),stale:true})).code,503)
for(const [country,rate,min,below] of [['NG',1472.41,'1000','999.99'],['KE',128.64,'128.64','128.63'],['UG',4261.01,'4262','4261'],['TZ',2747.06,'2747.06','2747.05']]){
 const small={...fixture(),country,rate,amount:below}
 assert.equal((await run(small)).code,'BANK_AMOUNT_BELOW_MINIMUM')
 assert.equal(small.orders,0)
 assert.equal((await run({...fixture(),country,rate,amount:min})).ok,true)
}
assert.equal((await run({...fixture(),amount:'800',band:'0.1'})).code,'BANK_AMOUNT_BELOW_MINIMUM')
assert.equal((await run({...fixture(),amount:'146.99',band:'0.1'})).code,'BANK_AMOUNT_BELOW_MINIMUM')
assert.equal((await run({...fixture(),amount:'1000',band:'1'})).ok,true)
assert.equal((await run({...fixture(),amount:'147',band:null})).code,'BANK_AMOUNT_BELOW_MINIMUM')
assert.equal((await run({...fixture(),amount:'2000',band:'2'})).code,'BANK_AMOUNT_BELOW_MINIMUM')
const unavailable={...fixture(),warm:null}
assert.equal((await run(unavailable)).code,503)
assert.equal(unavailable.rates,0)
assert.equal(unavailable.orders,0)
console.log('PASS four local minimum boundaries, stale quotes and no retry after failed parallel FX')
console.log('PASS direct empty estimate, saved quote reuse, preflight limit, final debit limit, missing debit and unavailable rate. No reservations or network calls.')
