import test from 'node:test'
import assert from 'node:assert/strict'
import {recipientMerchants, recipientOrderQuery, recipientPreferences} from '../../api/pocket/bank-recipient-storage.ts'
import {createPocketBankWithdrawHandler} from '../../api/pocket/bank-withdraw.ts'

test('recipient queries isolate owners, exclude other services and preserve preference ordering',async()=>{
  const {PGlite}=await import(process.env.POCKET_PGLITE)
  const db=new PGlite()
  try {
    await db.exec('CREATE TABLE render_durable_kv(store_key text PRIMARY KEY,value jsonb)')
    const merchant={owner_id:'alice',merchant_id:'a',source:'bank-withdraw',encrypted_bank_details:{fixture:true}}
    const action={ownerId:'alice',action:'bank-recipient.preference',updatedAt:10}
    const put=(key,value)=>db.query('INSERT INTO render_durable_kv VALUES ($1,$2::jsonb)',[key,JSON.stringify(value)])
    await put('m',{merchants:{a:merchant,b:{...merchant,owner_id:'bob',merchant_id:'b'},c:{...merchant,source:'checkout'},d:{...merchant,encrypted_bank_details:null}}})
    await put('o',{orders:{a:{merchant_id:'a',tx_hash:'verified',unneeded:'omit'},b:{merchant_id:'b',tx_hash:'other'}}})
    await put('p',{actions:{a:action,b:{...action,ownerId:'bob',updatedAt:12},c:{...action,action:'other',updatedAt:15},d:{...action,updatedAt:9}}})
    assert.deepEqual((await db.query(recipientMerchants,['m','alice'])).rows,[{item:merchant}])
    assert.deepEqual((await db.query(recipientMerchants,['m','unknown'])).rows,[])
    const orders=(await db.query(recipientOrderQuery(1),['o',['a']])).rows
    for(const size of [1,32,33,300]){
      const keys=['a',...Array.from({length:size-1},(_,i)=>'missing'+i)]
      assert.deepEqual((await db.query(recipientOrderQuery(size),['o',keys])).rows,orders)
    }
    assert.deepEqual((await db.query(recipientOrderQuery(0),['o',[]])).rows,[])
    assert.equal(orders.length,1)
    assert.equal(orders[0].tx_hash,'verified')
    assert.ok(!('unneeded' in orders[0]))
    assert.deepEqual((await db.query(recipientPreferences,['p','alice',1])).rows,[{item:action}])
    assert.deepEqual((await db.query(recipientPreferences,['p','alice',500])).rows.map(r=>r.item.updatedAt),[10,9])
  } finally {await db.close()}
})

test('reads overlap but saving a favourite waits for the write before reading back',async()=>{
  let events=[],saved
  const handler=createPocketBankWithdrawHandler({
    verifyUser:async()=>({userId:'alice'}),
    listRecipients:async()=>{events.push('recipients');await new Promise(setImmediate);events.push('loaded');return [{id:'m',bankCode:'bank',accountNumber:'1234567890'}]},
    recordAction:async row=>{await new Promise(setImmediate);events.push('saved');saved=row},
    listActions:async()=>{events.push('preferences');return saved?[saved]:[]}
  })
  const run=action=>handler({method:'POST',body:{action,recipientId:'m',favourite:true}},
    {setHeader(){},status(){return this},json(result){return result}})
  assert.equal((await run('recipients')).data[0].favourite,false)
  assert.deepEqual(events,['recipients','preferences','loaded'])
  events=[]
  assert.equal((await run('favouriteRecipient')).data[0].favourite,true)
  assert.deepEqual(events,['recipients','loaded','saved','preferences'])
})
