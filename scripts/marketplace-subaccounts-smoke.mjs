import {createPocketNotificationsHandler} from '../api/pocket/notifications.ts'
import assert from 'node:assert/strict'
import {createSubaccounts} from '../api/marketplace/subaccounts.ts'
import {createMarketplaceSellerIdentity} from '../api/marketplace/seller-identity.ts'
let s={links:[],sessions:[]},now=1000
const p={id:'dev_test',ownerId:'owner',name:'Store',capabilities:['marketplace_payments']}
const d={walletOwner:async(_,b)=>b==='sender'?'s':'owner',now:()=>now,projects:async()=>({dev_test:p}),read:async()=>structuredClone(s),write:async fn=>s=fn(structuredClone(s))}
const service=createSubaccounts(d),m=service.mobile
const owner={userId:'owner'},seller={userId:'s',email:'Seller@shop.org',emailVerifiedAt:1}
const body={action:'create',projectId:p.id,name:'Test',email:'seller@shop.org',commissionBps:250,settlement:'wallet_usdc'}
for(const b of [{sellerId:'old'},{commissionBps:1.1},{commissionBps:10000},{email:'x'},{settlement:'x'}])await assert.rejects(m(owner,{...body,...b}))
await assert.rejects(m(seller,body))
const a=await m(owner,body),sellerId=a.sellerId
assert.deepEqual(a,await m(owner,body))
assert(!JSON.stringify(s).includes('@'))
await assert.rejects(m(owner,{...body,commissionBps:0}))
assert.deepEqual(await m(owner,{action:'list',projectId:p.id}),[a])
assert.deepEqual(await m(seller,{action:'invitations'}),[a])
const sellerReads={}
const handler=createPocketNotificationsHandler({verifyUser:async r=>r.user,read:async()=>({items:[],sellerReads}),markRead:async(_,ids)=>ids.forEach(id=>sellerReads[id]=now),invitations:service.invitations})
async function inbox(user=seller,ids){
 const res={setHeader(){},status(n){throw Error(String(n))},json(body){return body}}
 return handler({user,method:ids?'POST':'GET',body:{action:'mark-read',ids}},res)
}
const notice=await inbox()
assert.equal(notice.unreadCount,1)
p.website='https://shop.example'
p.brandImageUrl='https://shop.example/logo.webp'
assert.equal((await inbox()).notices[0].invitation.brandImageUrl,p.brandImageUrl)
assert.equal((await m(seller,{action:'invitations'}))[0].brandImageUrl,p.brandImageUrl)
for(const bad of ['https://unrelated.example/logo.png','https://shop.example/logo.svg','http://shop.example/logo.png','bad']){
 p.brandImageUrl=bad
 assert.equal((await inbox()).notices[0].invitation.brandImageUrl,undefined)
}
delete p.brandImageUrl
assert.equal(notice.notices[0].invitation.sellerId,sellerId)
assert.equal((await inbox({...seller,email:'someone@example.com'})).notices.length,0)
assert.equal((await inbox({...seller,emailVerifiedAt:undefined})).notices.length,0)
assert.equal((await inbox(seller,[notice.notices[0].eventId])).unreadCount,0)
assert.equal((await inbox()).notices.length,1)
assert.equal(s.links.length,0)
const consent={action:'accept',sellerId,consent:true}
for(const u of [owner,{...seller,emailVerifiedAt:undefined},{...seller,email:'seller+1@shop.org'}])await assert.rejects(m(u,consent))
await assert.rejects(m(seller,{...consent,consent:false}))
const identity=createMarketplaceSellerIdentity({...d,mutate:d.write,authorize:async()=>true,project:async()=>({name:'Store',allowedOrigins:['https://example.com']})})
const session=await identity.issue(p.id,sellerId,'key_id','https://example.com/')
await assert.rejects(identity.connect(session.verificationUrl.split('token=')[1],'attacker',true),/Pocket Business/)
const row={sellerId,beneficiaryId:'sender',role:'seller',settlement:'wallet_usdc',amount:'9.75'},fee={...row,beneficiaryId:'market',role:'platform',amount:'0.25'}
const check=(...rows)=>service.validate(p.id,rows)
await assert.rejects(check(row,fee))
p.operationalStatus='suspended'
await assert.rejects(m(seller,consent))
p.operationalStatus='active'
await m(seller,consent)
await m(seller,consent)
assert.equal(s.links.length,1)
assert.equal((await inbox()).notices.length,0)
assert.equal(s.links[0].owner,'s')
await assert.rejects(m({...seller,userId:'other'},consent))
assert.deepEqual(await m(seller,{action:'invitations'}),[])
await check(row,fee)
await assert.rejects(check({...row,beneficiaryId:'market'},fee))
await assert.rejects(check(row,{...fee,beneficiaryId:'sender'}))
await assert.rejects(service.destination(p.id,{...row,settlement:'cash_balance'}))
await check({...row,sellerId:'legacy'})
for(const invalid of [[row],[row,{...fee,amount:'0.26'}],[{...row,settlement:'cash_balance'},fee],[row,{...fee,sellerId:'other'}]])await assert.rejects(check(...invalid))
s.links[0].revokedAt=now
await assert.rejects(check(row,fee))
const b={...body,email:'second@test.org'}
const other={...seller,email:b.email,userId:'other'},second=await m(owner,b)
now+=8*86400000
await assert.rejects(m(other,{...consent,sellerId:second.sellerId}))
const renewed=await m(owner,b)
assert.notEqual(second.sellerId,renewed.sellerId)
await m(other,{action:'decline',sellerId:renewed.sellerId})
await assert.rejects(m(other,{...consent,sellerId:renewed.sellerId}))
assert.equal((await inbox(other)).notices.length,0)
console.log('Seller subaccounts and scoped inbox passed')
