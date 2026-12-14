// Run with node --import tsx and @electric-sql/pglite installed in the test environment.
import assert from 'node:assert/strict'
import {appendAudit,insertAuditedDraft,insertDraft,insertOrder,insertExecution,removePublished} from '../api/pocket/bank-review-storage.ts'
const {PGlite}=await import(process.env.PGLITE_MODULE || '@electric-sql/pglite')
const db=new PGlite()
const json=JSON.stringify
try{
 await db.exec('create table render_durable_kv(store_key text primary key, value jsonb, updated_at timestamptz)')
 const initial={actions:{old:{action:'other'}},orders:{funded:{status:'settled'}},merchants:{old:{}},intents:{old:{}},ledgerOutbox:{other:{id:'old'}},idempotency:{old:'old'}}
 await db.query('insert into render_durable_kv values ($1,$2,now())',['test',json(initial)])
 const run=async(sql,args,count=1)=>assert.equal((await db.query(sql,['test',...args])).affectedRows,count)
 const read=async()=> (await db.query('select value from render_durable_kv where store_key=$1',['test'])).rows[0].value
 const audit={action:'prepare-direct-bank-payout',ownerId:'owner',idempotencyKey:'key'}
 await run(appendAudit,['a',json({...audit,id:'a'}),json(audit)])
 await run(appendAudit,['b',json({...audit,id:'b'}),json(audit)],0)
 const draft=[json({m:{id:'m'}}),json({i:{id:'i'}}),'m','i']
 await run(insertDraft,draft)
 await run(insertDraft,draft,0)
 const fresh=[json({m2:{id:'m2'}}),json({i2:{id:'i2'}}),'m2','i2','audit:i2',json(audit)]
 await run(insertAuditedDraft,fresh)
 await run(insertAuditedDraft,fresh,0)
 assert.deepEqual((await db.query("select value from render_durable_kv where store_key='audit:i2'")).rows[0].value,audit)
 await assert.rejects(run(insertAuditedDraft,[json({m3:{}}),json({i3:{}}),'m3','i3','audit:i2',json(audit)]),/duplicate key/)
 assert(!(await read()).intents.i3)
 const order=[json({p:{id:'p'},i:{id:'p'}}),['i','p']]
 await run(insertOrder,order)
 await run(insertOrder,order,0)
 await run(insertOrder,[json({funded:{status:'initiated'},q:{}}),['funded','q']],0)
 const events={prepared:{state:'prepared'},authorized:{state:'authorized'}}
 const exec=[json({e:{id:'e',state:'authorized'}}),json({k:'e'}),json(events),'e','k']
 await run(insertExecution,exec)
 await run(insertExecution,[json({f:{}}),json({k:'f'}),json(events),'f','k'],0)
 await run(removePublished,[Object.keys(events),json({prepared:{state:'changed'}})],0)
 assert.deepEqual((await read()).ledgerOutbox,{...initial.ledgerOutbox,...events})
 await run(removePublished,[Object.keys(events),json(events)])
 const result=await read()
 assert.deepEqual(result.ledgerOutbox,initial.ledgerOutbox)
 assert.deepEqual(Object.keys(result.actions).sort(),['a','old'])
 assert.equal(result.orders.funded.status,'settled')
 assert.equal(result.orders.i.id,result.orders.p.id)
 assert.equal(result.intents.e.state,'authorized')
 assert.equal(result.idempotency.k,'e')
 assert(!result.intents.f)
 assert(result.merchants.old && result.intents.old && result.actions.old)
 console.log('PASS PostgreSQL bank drafts, audit dedupe, alias protection, execution replay, conditional outbox cleanup and unrelated rows')
}finally{await db.close()}
