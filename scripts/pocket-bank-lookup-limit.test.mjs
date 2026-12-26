import {test} from 'node:test'
import {verifyNgPosBankAccount} from '../api/ng-pos.ts'

test('Kenya and Tanzania resolve and validate with one directory read, retaining route restrictions',async t=>{
 const key=process.env.PAYCREST_API_KEY
 t.after(()=>{if(key===undefined) delete process.env.PAYCREST_API_KEY;else process.env.PAYCREST_API_KEY=key})
 process.env.PAYCREST_API_KEY='fixture'
 let directories=0,checks=0
 t.mock.method(globalThis,'fetch',async(url,init)=>{
  if(url.includes('/institutions/')){
   directories++
   return Response.json({data:[{name:'Test Bank',code:'TESTBANK',type:'bank'},{name:'Other',code:'TESTOTHR',type:'unsupported'}]})
  }
  assert.ok(url.endsWith('/verify-account'))
  assert.equal(JSON.parse(init.body).institution,'TESTBANK')
  checks++
  return Response.json({data:{accountName:'Fixture Name'}})
 })
 for(const currency of ['KES','TZS']){
  const request={currency,bank_code:'001',bank_name:'Test Bank',account_number:'0123456789'}
  assert.equal((await verifyNgPosBankAccount(request)).bank_code,'TESTBANK')
  await assert.rejects(verifyNgPosBankAccount({...request,bank_name:'Other'}),/Select a bank/)
 }
 assert.equal(directories,4)
 assert.equal(checks,2)
})
import assert from 'node:assert/strict'
import {createPocketBankVerifyHandler} from '../api/pocket/bank-receive-verify.ts'
import {rateLimit} from '../api/rate-limit.ts'
const body={account_number:'0123456789',bank_name:'Test Bank',bank_code:'001'}
const data={account_name:'Fixture Name',bank_code:'001'}
const run=async(handler,userId,ip='any',payload=body)=>{
 const headers={}
 const res={headers,setHeader(k,v){headers[k]=v},statusCode:200,status(n){this.statusCode=n;return this},json(value){this.body=value;return this}}
 await handler({body:payload,method:'POST',ip,userId},res)
 return res
}
const verifyUser=async req=>({userId:req.userId})
test('recipient lookup shares only concurrent reads for the same authenticated owner',async()=>{
 let calls=0
 const h=createPocketBankVerifyHandler({verifyUser,verifyAccount:async()=>{calls++;await new Promise(setImmediate);return data}})
 const replies=await Promise.all([run(h,'a'),run(h,'a'),run(h,'b'),run(h,'a','any',{...body,account_number:'0123456788'})])
 assert.equal(calls,3)
 assert.ok(replies.every(r=>r.statusCode===200&&r.body.account_name===data.account_name))
 await run(h,'a')
 assert.equal(calls,4)
})
test('user allowance follows the owner across IPs; one owner cannot spend another user allowance',async()=>{
 let calls=0
 const h=createPocketBankVerifyHandler({verifyUser,verifyAccount:async()=>{calls++;return data}})
 for(let n=0;n<20;n++)assert.equal((await run(h,'one')).statusCode,200)
 const blocked=await run(h,'one','elsewhere')
 assert.equal(blocked.statusCode,429)
 assert.ok(Number(blocked.headers['Retry-After'])>0)
 assert.equal((await run(h,'two')).statusCode,200)
 assert.equal(calls,21)
})
test('IP allowance is isolated from other API requests and still enforces its cap',async()=>{
 const limiter=name=>{const middleware=rateLimit({name,windowMs:60000,max:60});return (req,res)=>middleware(req,res,()=>res.json({ok:true}))}
 const unrelated=limiter('strict'),bank=limiter('pocket-bank-lookup-ip')
 for(let n=0;n<61;n++)await run(unrelated,'u')
 for(let n=0;n<60;n++)assert.equal((await run(bank,'u')).statusCode,200)
 assert.equal((await run(bank,'u')).statusCode,429)
 assert.equal((await run(bank,'u','another')).statusCode,200)
})

test('only explicit verify-account responses identify a mismatch, outages remain retryable',async t=>{
 const key=process.env.PAYCREST_API_KEY
 t.after(()=>{if(key===undefined)delete process.env.PAYCREST_API_KEY;else process.env.PAYCREST_API_KEY=key})
 process.env.PAYCREST_API_KEY='fixture'
 const handler=createPocketBankVerifyHandler({verifyUser,verifyAccount:verifyNgPosBankAccount})
 let response
 t.mock.method(globalThis,'fetch',async()=>response)
 for(const [status,message,reason] of [
  [400,'Account number does not match the selected bank.','BANK_ACCOUNT_MISMATCH'],
  [422,'Account not found','BANK_ACCOUNT_INVALID'],
  [400,'Account verification failed'],[404,'Route not found'],[503,'Invalid account'],[401,'Unauthorized']
 ]){
  response=Response.json({message},{status})
  const result=await run(handler,'test-owner','fixture',{...body,bank_code:'TESTBANK'})
  assert.equal(result.body.error.reason,reason)
  assert.equal(result.body.error.retryable,!reason)
  if(!reason)assert.notEqual(result.body.error.message,message)
 }
})
