import {createRequire} from 'node:module'
import assert from 'node:assert/strict'
import {multiJournal} from '../api/pocket/gateway-multi-journal.mjs'
const {PGlite}=createRequire(import.meta.url)(process.env.POCKET_PGLITE||'@electric-sql/pglite')
const db=new PGlite()
try{
 const journal=multiJournal((q,p)=>db.query(q,p))
 const owner='fixture-user',address='0x'+'1'.repeat(40),other='0x'+'2'.repeat(40)
 const pay=()=>journal.start({owner,payment:'cash-send:fixture',sources:[{domain:6,depositor:other},{domain:26,depositor:address}],
  review:async()=>{throw Error('fixture cancelled')},submit:async()=>assert.fail()})
 const gift=(run,user=owner,account=address)=>journal.withArcGiftSource(user,account,run)
 await gift(async()=>{
   assert.equal((await pay()).state,'busy')
   await assert.rejects(gift(()=>assert.fail(),'another'),/busy/)
   await assert.rejects(gift(()=>assert.fail(),owner,other),/busy/)
   assert.equal(await gift(()=>42,'another',other),42)
 })
 await assert.rejects(gift(()=>{throw Error('fixture declined')}),/declined/)
 await assert.rejects(pay(),/not submitted/i)
 assert.equal(await gift(()=>19),19)
 assert.equal((await db.query('SELECT payment FROM pocket_gateway_multi_v1')).rows.length,0)
 console.log('PASS shared wallet and owner reservation, concurrent unrelated user, cleanup and subsequent send')
}finally{await db.close()}