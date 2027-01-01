import assert from 'node:assert/strict'
import {createCheckoutSessionPersistence} from '../src/lib/checkoutCircleSession.ts'
const rows=new Map(),storage={getItem:k=>rows.get(k)||null,setItem:(k,v)=>rows.set(k,v),removeItem:k=>rows.delete(k),key:i=>[...rows.keys()][i]||null,get length(){return rows.size}}
const owner={userId:'payer',email:'payer@example.invalid',walletAppId:'privy-app'},wallet={id:'base-wallet',address:'0x'+'1'.repeat(40),blockchain:'BASE'},arb={...wallet,id:'arb-wallet',blockchain:'ARB'}
const original={chain:'base',appId:'circle-app',deviceId:'device',wallet,userToken:'user',refreshToken:'refresh',encryptionKey:'never-persist'}
let device='device',fail='',calls=0,resolveWrong=false,resolveCalls=0,during=()=>{},duringResolve=()=>{}
const sessions=createCheckoutSessionPersistence({storage:()=>storage,identity:async()=>({appId:'circle-app',deviceId:device}),refresh:async s=>{calls++;assert.equal(s.encryptionKey,'');during();if(fail)throw Error(fail);return{...s,userToken:'user-'+calls,refreshToken:'refresh-'+calls,encryptionKey:'renewed'}},resolve:async(s,token,chain,w)=>{resolveCalls++;duringResolve();return {...s,chain,wallet:resolveWrong?{...w,id:'wrong'}:w}}})
sessions.save(owner,original);assert.equal(rows.size,1);assert.ok(![...rows.values()][0].includes('encryptionKey'));assert.ok(![...rows.values()][0].includes('never-persist'))
assert.equal((await sessions.restore(owner,'auth','base',wallet,()=>true)).encryptionKey,'renewed')
assert.equal((await sessions.restore(owner,'auth','arbitrum',arb,()=>true)).wallet.id,'arb-wallet');assert.equal(rows.size,1,'Networks share the rotated renewal record')
assert.equal((await sessions.restore(owner,'auth','base',wallet,()=>true)).wallet.id,'base-wallet')
for(const [network,blockchain] of [['polygon','MATIC'],['ethereum','ETH']]){const expected={...wallet,id:network+'-wallet',blockchain};assert.equal((await sessions.restore(owner,'auth',network,expected,()=>true)).wallet.id,expected.id);assert.equal(rows.size,1)}
assert.equal(await sessions.restore({...owner,userId:'receiver'},'auth','base',wallet,()=>true),undefined)
fail='temporary network failure';await assert.rejects(sessions.restore(owner,'auth','base',wallet,()=>true),/temporary/);assert.equal(rows.size,1)
fail='refresh token expired HTTP 401';assert.equal(await sessions.restore(owner,'auth','base',wallet,()=>true),undefined);assert.equal(rows.size,0)
fail='Circle did not return a refreshed wallet session.';sessions.save(owner,original);assert.equal(await sessions.restore(owner,'auth','base',wallet,()=>true),undefined);assert.equal(rows.size,0,'Incomplete refresh responses clear the unusable session')
fail='';sessions.save(owner,original);device='other-device';assert.equal(await sessions.restore(owner,'auth','base',wallet,()=>true),undefined);assert.equal(rows.size,0)
device='device';sessions.save(owner,original);const beforeResolve=resolveCalls;assert.equal((await sessions.restore(owner,'auth','base',undefined,()=>true)).wallet.id,'base-wallet');assert.equal(resolveCalls,beforeResolve,'Missing link restores the Circle session without calling the link-dependent resolve endpoint')
sessions.save(owner,original);resolveWrong=true;assert.equal(await sessions.restore(owner,'auth','base',wallet,()=>true),undefined);assert.equal(rows.size,0,'Wallet identity mismatch clears the stale browser session and permits fresh OTP')
resolveWrong=false;sessions.save(owner,original);during=()=>sessions.clear(owner);assert.equal(await sessions.restore(owner,'auth','base',wallet,()=>true),undefined);assert.equal(rows.size,0,'Logout wins over renewal')
console.log('PASS checkout renewal: no stored encryption key, cross-network refresh rotation, owner/device isolation, missing-link recovery, expiry, outage retention, stale-wallet cleanup and logout race.')

during=()=>{};sessions.save(owner,original);duringResolve=()=>sessions.clear(owner);assert.equal(await sessions.restore(owner,'auth','base',wallet,()=>true),undefined);assert.equal(rows.size,0,'Logout also wins during wallet resolution')

// Model an installed web app resuming while the original tab still holds the old token.
duringResolve=()=>{}
sessions.save(owner,original)
const rotated=await sessions.restore(owner,'auth','base',wallet,()=>true)
sessions.saveIfCurrent(owner,original)
assert.equal(JSON.parse([...rows.values()][0]).session.refreshToken,rotated.refreshToken)
sessions.clear(owner)
sessions.saveIfCurrent(owner,rotated)
assert.equal(rows.size,0,'Late work cannot recreate a signed-out session')

let committed
const checkpoint=createCheckoutSessionPersistence({
 storage:()=>storage,
 identity:async()=>({appId:original.appId,deviceId:original.deviceId}),
 refresh:async()=>rotated,
 flush:async()=>{committed=JSON.parse([...rows.values()][0]).session.refreshToken},
 resolve:async()=>{assert.equal(committed,rotated.refreshToken);throw Error('Wallet lookup interrupted')},
})
checkpoint.save(owner,original)
await assert.rejects(checkpoint.restore(owner,'auth','base',wallet,()=>true),/Wallet lookup interrupted/)
assert.equal(committed,rotated.refreshToken)
console.log('PASS rotated session is committed before wallet lookup, survives stale writes and respects logout.')
