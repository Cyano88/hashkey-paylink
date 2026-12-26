import test from 'node:test'
import assert from 'node:assert/strict'
import { createBankVerifier } from '../../api/pocket/bank-auth.ts'

const req = id => ({headers:id?{authorization:'Bearer '+id}:{}})
function fixture(t) {
  const prior = process.env.PRIVY_APP_ID, secret = process.env.PRIVY_APP_SECRET
  process.env.PRIVY_APP_ID='fixture'
  process.env.PRIVY_APP_SECRET='fixture'
  t.after(()=>{
    if(prior===undefined)delete process.env.PRIVY_APP_ID
    else process.env.PRIVY_APP_ID=prior
    if(secret===undefined)delete process.env.PRIVY_APP_SECRET
    else process.env.PRIVY_APP_SECRET=secret
  })
  const state={keys:0,checks:0,users:0,now:1000}
  state.verify=createBankVerifier(app=>({
    async getVerificationKey(){
      state.keys++
      if(state.stall)return new Promise(resolve=>{state.release=resolve})
      await new Promise(setImmediate)
      if(state.failed)throw Error('unavailable')
      return 'fixture-key-'+app
    },
    async verifyAuthToken(token,key){
      state.checks++
      assert.equal(key,'fixture-key-'+app)
      if(token==='invalid')throw Error('invalid')
      return {userId:token,sessionId:'session-'+token}
    },
    async getUserById(id){
      state.users++
      return {id:state.mismatch?'other':id,linkedAccounts:[{type:'email',address:id+'@example.com'}]}
    }
  }),()=>state.now)
  return state
}
test('deposit reads begin only after a valid token and never bypass profile matching',async t=>{
 const s=fixture(t),owners=[]
 await assert.rejects(s.verify(req('invalid'),id=>owners.push(id)))
 assert.deepEqual(owners,[])
 s.mismatch=true
 await assert.rejects(s.verify(req('alice'),id=>{assert.equal(s.users,0);owners.push(id)}),{status:401})
 assert.deepEqual(owners,['alice'])
})
test('concurrent bank requests share app key only, check tokens and users every time',async t=>{
  const s=fixture(t)
  const result=await Promise.all(['alice','bob','alice'].map(id=>s.verify(req(id))))
  assert.deepEqual(result.map(u=>u.email),['alice@example.com','bob@example.com','alice@example.com'])
  assert.deepEqual([s.keys,s.checks,s.users],[1,3,3])
  s.now+=60000
  await s.verify(req('alice'))
  process.env.PRIVY_APP_ID='different'
  await s.verify(req('bob'))
  assert.deepEqual([s.keys,s.checks,s.users],[3,5,5])
})
test('failed key read releases waiters, invalid tokens and mismatched users fail closed',async t=>{
  const s=fixture(t)
  await assert.rejects(s.verify(req()),{status:401})
  s.failed=true
  await Promise.all(['alice','bob'].map(id=>assert.rejects(s.verify(req(id)),/unavailable/)))
  assert.deepEqual([s.keys,s.checks,s.users],[1,0,0])
  s.failed=false
  await s.verify(req('alice'))
  await assert.rejects(s.verify(req('invalid')),/invalid/)
  assert.deepEqual([s.keys,s.checks,s.users],[2,2,1])
  s.mismatch=true
  await assert.rejects(s.verify(req('alice')),{status:401})
})
test('a stalled key read cannot hold later requests or overwrite the replacement',async t=>{
  const s=fixture(t)
  t.mock.timers.enable({apis:['setTimeout']})
  s.stall=true
  const pending=Promise.all(['alice','bob'].map(id=>assert.rejects(s.verify(req(id)),{status:503})))
  t.mock.timers.tick(5000)
  await pending
  s.stall=false
  await s.verify(req('alice'))
  s.release('stale-key')
  await s.verify(req('bob'))
  assert.deepEqual([s.keys,s.checks,s.users],[2,2,2])
})
