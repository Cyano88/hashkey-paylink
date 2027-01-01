import test from 'node:test'
import assert from 'node:assert/strict'
import {bankAllowanceOrders,bankDraftByIntent} from '../../api/pocket/bank-review-storage.ts'

test('bank review reads only the owned draft and exact ledger order keys',async()=>{
  const {PGlite}=await import(process.env.POCKET_PGLITE)
  const db=new PGlite()
  try{
    await db.exec('CREATE TABLE render_durable_kv(store_key text PRIMARY KEY,value jsonb)')
    const write=(key,value)=>db.query('INSERT INTO render_durable_kv VALUES ($1,$2::jsonb)',[key,JSON.stringify(value)])
    const source='bank-withdraw'
    const merchant={merchant_id:'m',owner_id:'alice',source}
    const intent={intent_id:'i',merchant_id:'m',source}
    await write('drafts',{merchants:{m:merchant},intents:{
      i:intent,other:{...intent,intent_id:'other',source:'pos'},stale:{...intent,intent_id:'stale',merchant_id:'gone'},
    }})
    const read=async(id,owner)=>(await db.query(bankDraftByIntent,['drafts',id,owner])).rows
    assert.deepEqual(await read('i','alice'),[{intent,merchant}])
    for(const [id,owner] of [['i','bob'],['other','alice'],['stale','alice'],['missing','alice']]){
      assert.deepEqual(await read(id,owner),[])
    }
    const orders=Object.fromEntries(Array.from({length:500},(_,n)=>['id'+n,{intent_id:'id'+n,status:'settled',raw:{data:'x'.repeat(512)}}]))
    orders.id1={intent_id:'id1',status:'refunded',paycrest_order_id:'p1',amount_usdc:'1.234567'}
    orders.id2={intent_id:'id2',status:'failed',tx_hash:'sent'}
    await write('paycrest',{orders})
    const ids=['id2','missing','id1','id2']
    const {rows}=await db.query(bankAllowanceOrders,['paycrest',ids])
    assert.deepEqual(rows.map(r=>r.item),[orders.id2,orders.id1,orders.id2])
    assert.ok(JSON.stringify(rows).length<JSON.stringify(orders).length/100)
    assert.deepEqual((await db.query(bankAllowanceOrders,['paycrest',[]])).rows,[])
  }finally{await db.close()}
})
