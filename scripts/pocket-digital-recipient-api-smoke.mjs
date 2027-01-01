import assert from 'node:assert/strict'
import {createPocketRequestsHandler} from '../api/pocket/requests.ts'
const email='emmanuel@example.test',user='user',evm='0x'+'a'.repeat(40),sol='So11111111111111111111111111111111111111112'
const profile={privyUserId:user,pocketId:'shy',email,nameStatus:'kyc_verified',resolvedName:'Private Full Name'}
async function call(body,overrides={}){
 const network=body.network
 const address=network==='solana'?sol:evm
 const handler=createPocketRequestsHandler({
  verifyUser:async()=>({userId:'sender'}),profiles:{get:async()=>profile,getByPocketId:async()=>profile},
  readWallet:async key=>({privyUserId:user,chain:network,purpose:'payment',circleWalletAddress:address}),
  findPaymentOwner:async(n,a)=>n===network&&a.toLowerCase()===address.toLowerCase()?user:null,
  findBscOwner:async()=>user,readBsc:async()=>({address}),readEmbeddedWallet:async()=>address,...overrides
 })
 const res={code:200,setHeader(){},status(code){this.code=code;return this},json(body){this.body=body;return this}}
 await handler({headers:{},method:'POST',body},res)
 assert.ok(!JSON.stringify(res.body).includes(email))
 assert.ok(!JSON.stringify(res.body).includes(profile.resolvedName))
 return res
}
for(const network of ['base','arc','solana','bsc','xlayer']){
 const address=network==='solana'?sol:evm
 const query={action:'resolve-address',address,network}
 const expected={network,address,name:'em...el@example.test',pocketId:'shy'}
 assert.deepEqual((await call(query)).body.recipient,expected)
 assert.deepEqual((await call({network,digitalAssets:true,action:'resolve-recipient',pocketId:'12345678'})).body.recipient,expected)
}
const q={action:'resolve-address',network:'base',address:evm}
for(const fixture of [{findPaymentOwner:async()=>null},{readWallet:async()=>null},{verifyUser:async()=>({userId:user})},...['agent','chain','owner','address'].map(k=>({readWallet:async()=>({chain:k==='chain'?'arc':'base',privyUserId:k==='owner'?'other':user,purpose:k==='agent'?'agent':'payment',circleWalletAddress:k==='address'?'0x'+'f'.repeat(40):evm})}))]){
 assert.equal((await call(q,fixture)).body.recipient,null)
}
assert.equal((await call({...q,address:sol})).code,400)
assert.equal((await call({...q,network:'polygon'})).code,400)
assert.equal((await call({...q,network:'solana',address:sol.toLowerCase()})).body.recipient??null,null)
assert.equal((await call(q,{findPaymentOwner:async()=>{throw Error('private')}})).code,503)
console.log('PASS merchant-independent Send lookup: 5 networks, masked display, aliases, self, mismatch, agent exclusion, failure')
