import {test} from 'node:test'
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
