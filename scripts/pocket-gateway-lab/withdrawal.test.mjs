import {cashSend} from '../../api/pocket/gateway-send.ts'
import {cashSendHistory} from '../../api/pocket/gateway-send-history.ts'
import {multiJournal,withdrawalFee} from '../../api/pocket/gateway-multi-journal.mjs'
import {encodeAbiParameters,padHex,keccak256,toHex} from 'viem'
import test from 'node:test'
import assert from 'node:assert/strict'
const hash=n=>'0x'+String(n).repeat(64)
const {PGlite}=await import(process.env.POCKET_PGLITE)
for(const external of [true,false])for(const network of ['base','arc'])test(network+(external?' external':' self')+' verified wallet credit before finality, single dispatch and notification',async()=>{
 const db=new PGlite()
 try{
 const arc=network==='arc',owner='user',payment='cash-send:12345678-1234-4123-8123-123456789012'
 const recipient='0x'+'1'.repeat(40),total='2755037'
 const r={domain:26,destinationDomain:arc?26:6,source:hash(1),units:total,cursor:'100',hash:hash(4),
 minter:'0x2222222d7164433c4c09b0b0d809a9b52c04c205',token:arc?'0x3600000000000000000000000000000000000000':'0x833589fcd6edb6e08f4c7c32d4f71b54bda02913',recipient,
 sendReceipt:{recipient,network,...(external?{externalSend:true}:{ownWallet:true}),credit:total,estimatedFee:'55375',maxDebit:'2810421'}}
 const fees={token:'USDC',total:'0.055376',perIntent:[{domain:r.domain,transferSpecHash:r.hash}]}
 for(const bad of [{token:'USDT'},{total:'0.055385'},{total:'0.0000001'},{perIntent:[]},{perIntent:[{domain:r.domain,transferSpecHash:hash(3)}]}])
  assert.equal(withdrawalFee(r,{...fees,...bad}),undefined)
 assert.equal(withdrawalFee(r,{...fees,total:'0'}),'0')
 const log={address:r.minter,blockNumber:110n,blockHash:hash(8),transactionHash:hash(9),logIndex:1,
 topics:[keccak256(toHex('AttestationUsed(address,address,bytes32,uint32,bytes32,bytes32,uint256)')),padHex(r.token),padHex(recipient),r.hash],
 data:encodeAbiParameters(['uint32','bytes32','bytes32','uint256'].map(type=>({type})),[r.domain,r.source,r.source,BigInt(total)])}
 const mint={...log,address:r.token,logIndex:0,topics:[keccak256(toHex('Transfer(address,address,uint256)')),hash(0),padHex(recipient)],data:toHex(BigInt(total),{size:32})}
 let finalized=99n,valid=false,posted=0
 const notices=[]
 const client={getChainId:async()=>arc?5042:8453,getBlock:async q=>({number:q.blockTag==='finalized'?finalized:114n,hash:hash(8)}),
 getLogs:async()=>[log],getTransactionReceipt:async()=>({status:'success',transactionHash:hash(9),blockNumber:110n,blockHash:hash(8),logs:valid?[log,mint]:[log]})}
 const journal=multiJournal((q,a)=>db.query(q,a),(...args)=>notices.push(args))
 const start=()=>journal.start({owner,payment,sources:[{domain:6,depositor:recipient}],review:async()=>({proofs:[r],total,expiresAt:Date.now()+60000}),submit:async()=>{posted++;return fees}})
 await start()
 const history=async()=>(await cashSendHistory(owner,async(q,a)=>(await db.query(q,a)).rows))[0]
 assert.equal((await history()).cashDebited,undefined)
 const due=()=>db.query('UPDATE pocket_gateway_multi_v1 SET due=now()')
 const drain=()=>journal.drain(client,client)
 const nextDue=async()=>(await db.query("SELECT due < now()+interval '8 seconds' AS soon FROM pocket_gateway_multi_v1")).rows[0].soon
 const unavailable={...client,getBlockNumber:async()=>{throw Error('RPC unavailable')}}
 const readStatus=()=>cashSend(owner,{action:'send-status',payment},{journal},unavailable,unavailable)
 const waiting=await readStatus()
 assert.equal(waiting.state,'checking')
 assert.ok(waiting.retryMs>0&&waiting.retryMs<=2000)
 assert.equal(waiting.dispatchedAt,(await history()).ts)
 const earlyRead=await readStatus()
 assert.ok(earlyRead.retryMs>0&&earlyRead.retryMs<=waiting.retryMs)
 assert.equal((await db.query('SELECT attempts FROM pocket_gateway_multi_v1')).rows[0].attempts,1)
 assert.equal(await nextDue(),true,'read errors must not leave the 90s scan lease')
 assert.equal((await journal.lookup(owner,payment)).state,'checking')
 assert.equal(notices.length,0)
 let height=111n
 client.getBlockNumber=async()=>height
 const logs=client.getLogs
 client.getLogs=async q=>q.toBlock>=log.blockNumber?logs():[]
 await due();await drain()
 assert.equal((await journal.lookup(owner,payment)).state,'checking','must keep two blocks of depth')
 const second=await journal.lookup(owner,payment)
 const expectedDelay=external&&!arc?1000:2500
 assert.ok(second.retryMs>expectedDelay-800&&second.retryMs<=expectedDelay)
 height=112n
 await due();await drain()
 assert.equal(await nextDue(),true,'missing mint still must not count as credit')
 assert.equal((await journal.lookup(owner,payment)).state,'checking')
 assert.equal(notices.length,0)
 valid=true
 const original=client.getBlock
 client.getBlock=async q=>q.blockNumber===110n?{hash:hash(6)}:original(q)
 await due();await drain()
 assert.equal((await journal.lookup(owner,payment)).state,'checking','noncanonical mint must not count')
 assert.equal(notices.length,0)
 client.getBlock=original
 await due()
 await Promise.all([drain(),drain()])
 assert.equal((await journal.lookup(owner,payment)).state,'funded')
 assert.equal((await history()).cashDebited,'2.810413')
 const done=await readStatus()
 assert.equal(done.state,'sent')
 assert.equal(done.retryMs,undefined)
 assert.equal(done.dispatchedAt,waiting.dispatchedAt)
 assert.equal((await history()).feeAmount,'0.055376')
 assert.equal((await journal.lookup(owner,payment)).receipt.actualFee,'55376')
 assert.deepEqual(notices,[[owner,payment]])
 assert.equal(await journal.activeSend(owner),undefined)
 await start();assert.equal(posted,1)
 await due();await drain()
 const pending=async()=>(await db.query('SELECT due IS NOT NULL AS pending FROM pocket_gateway_multi_v1')).rows[0].pending
 assert.equal(await pending(),true)
 finalized=115n;await due();await drain()
 assert.equal(await pending(),false)
 assert.equal(notices.length,1)
 }finally{await db.close()}
})
