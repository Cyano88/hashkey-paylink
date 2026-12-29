import {createHash} from 'node:crypto'
import test from 'node:test'
import assert from 'node:assert/strict'
import {depositService} from '../../api/pocket/gateway-base-deposits.ts'

test('naira top-up uses only verified proceeds and never creates a second debit',async t=>{
 const {PGlite}=await import(process.env.POCKET_PGLITE)
 const db=new PGlite()
 const allow=owner=>process.env.POCKET_NAIRA_OWNER_SHA256=createHash('sha256').update(owner).digest('hex')
 allow('me')
 const old=process.env.POCKET_NAIRA_FUNDING
 t.after(async()=>{if(old===undefined)delete process.env.POCKET_NAIRA_FUNDING;else process.env.POCKET_NAIRA_FUNDING=old;await db.close()})
 const wallet='0x'+'11'.repeat(20),arc='0x'+'22'.repeat(20),ref='pcng-'+'a'.repeat(32)
 const query=(sql,args)=>db.query(sql,args)
 await query('CREATE TABLE pocket_personal_ngn_orders(reference text, owner text, intent jsonb, delivery jsonb, proof text, state text)')
 await query("INSERT INTO pocket_personal_ngn_orders VALUES($1,'me',$2,$3,'proof','ready_for_review')",[ref,{wallet},{amount:'10.55'}])
 let signatures=0,unstable=false,count=0
 const service=depositService({query,fastEnabled:()=>true,
  read:async key=>{const chain=key.endsWith(':arc-mainnet')?'arc':'base';return {privyUserId:'me',chain,purpose:'payment',circleBlockchain:chain.toUpperCase(),circleWalletId:chain+'1',circleWalletAddress:chain==='arc'?arc:wallet}},
  fastReview:async(input,address,arcId,credit)=>{
   const fee=unstable?27000n+BigInt(++count):27000n
   return {plan:{arc:address,arcId,providerFee:'25000',signedQuote:'0x1234',expiry:Date.now()+120000},credit,fee:String(fee),debit:String(BigInt(credit)+fee),validMs:30000}
  },
  authorize:async a=>a==='valid',baseBalance:async()=>50000000n,create:async()=>({challengeId:'test-'+(++signatures)})})
 const review=(patch={})=>service.handle('me',{action:'deposit-review',userToken:'test',nairaRef:ref,budget:'10550000',fast:true,...patch})
 process.env.POCKET_NAIRA_FUNDING='false'
 await assert.rejects(review())
 process.env.POCKET_NAIRA_FUNDING='true'
 for(const patch of [{budget:'9950000'},{budget:'10550001'},{credit:'1'},{nairaRef:'pcng-'+'b'.repeat(32)}])await assert.rejects(review(patch))
 await query("UPDATE pocket_personal_ngn_orders SET owner='other'")
 await assert.rejects(review())
 await query("UPDATE pocket_personal_ngn_orders SET owner='me',proof=NULL")
 await assert.rejects(review())
 await query("UPDATE pocket_personal_ngn_orders SET proof='proof'")
 unstable=true
 await assert.rejects(review(),/Quote changed/)
 assert.equal((await query('SELECT id FROM pocket_gateway_deposit_v1')).rows.length,0)
 unstable=false
 const a=await review(),b=await review()
 assert.equal(a.credit,'10523000')
 assert.equal(a.fee,'27000')
 assert.equal(a.debit,'10550000')
 assert.equal(signatures,0)
 const confirm=id=>service.handle('me',{action:'deposit-confirm',userToken:'test',approval:'valid',id})
 assert.equal((await confirm(a.id)).state,'approval')
 assert.equal((await review()).id,a.id)
 await assert.rejects(confirm(b.id),/unique/)
 assert.equal(signatures,1)
 await query("UPDATE pocket_gateway_deposit_v1 SET state='completed',active_owner=NULL,active_wallet=NULL,hash=$1 WHERE id=$2",['0x'+'3'.repeat(64),a.id])
 const restored=await review()
 assert.equal(restored.state,'completed')
 assert.equal(restored.receipt.credit,'10523000')
 assert.equal(signatures,1)
})
