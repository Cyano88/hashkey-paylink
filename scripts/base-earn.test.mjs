import {transferHash} from '../api/pocket/gateway-delivery.mjs'
import {performance} from '../api/pocket/base-earn-performance.ts'
import test from 'node:test'
import assert from 'node:assert/strict'
import {DatabaseSync} from 'node:sqlite'
import {decodeFunctionData,parseAbi,encodeEventTopics,encodeAbiParameters} from 'viem'
import {abi,usdc,simulateEarn,earnBatch,vaults,verifyEarn} from '../api/pocket/base-earn-plan.ts'
import {eligible} from '../api/pocket/base-earn-rates.ts'
import {run} from '../api/pocket/base-earn.ts'
import {evmGasRecipient} from '../src/lib/platformFees.ts'

const wallet='0x'+'1'.repeat(40),vault='gauntlet',owner='test',gross='1000000'
const info={address:vaults[vault],chain:8453,currentApy:0.04,asOf:Date.now()}
const plan={wallet,vault,gross:1000000n,withdraw:false}
const batch=parseAbi(['function executeBatch((address target,uint256 value,bytes data)[] calls)'])
const calls=data=>decodeFunctionData({abi:batch,data}).args[0]
const decode=call=>decodeFunctionData({abi,data:call.data})
const gateway='0x77777777dcc4d5a8b6e418fd04d8997ef11000ee'
test('deposit grants only the net USDC and clears the allowance',async()=>{
 const result=await simulateEarn(plan,200000000000n,async()=> '0.000000005')
 assert.equal(result.fee,10n)
 const c=calls(result.data)
 assert.deepEqual(c.map(i=>decode(i).functionName),['approve','approve','deposit','approve','transfer'])
 assert.equal(decode(c[1]).args[1],999990n)
 assert.equal(decode(c[2]).args[1].toLowerCase(),wallet)
 assert.equal(decode(c[3]).args[1],0n)
 assert.equal(decode(c[4]).args[1],10n)
 assert.throws(()=>earnBatch({...plan,vault:'unknown'},10n))
 assert.throws(()=>earnBatch(plan,1000000n))
})
test('withdrawal sends net to Gateway in the same wallet batch',()=>{
 const c=calls(earnBatch({...plan,withdraw:true},10n))
 assert.deepEqual(decode(c[0]).args,[1000000n,wallet,wallet])
 assert.equal(c[3].target.toLowerCase(),gateway)
 assert.equal(decode(c[2]).args[1],999990n)
 assert.equal(decode(c[4]).args[1],0n)
})
test('stale rate or changed contract blocks new deposits',()=>{
 assert.ok(eligible(info,vault))
 for(const change of [{address:wallet},{chain:5042},{currentApy:null},{asOf:0}])assert.equal(eligible({...info,...change},vault),false)
})
const hash='0x'+'2'.repeat(64)
function receipt(withdraw){
 function log(address,eventName,args,amounts){
  return {address,transactionHash:hash,blockHash:hash,removed:false,topics:encodeEventTopics({abi,eventName,args}),data:encodeAbiParameters(amounts.map(()=>({type:'uint256'})),amounts)}
 }
 return {status:'success',transactionHash:hash,blockHash:hash,blockNumber:1n,logs:[
  log(vaults[vault],withdraw?'Withdraw':'Deposit',{sender:wallet,owner:wallet,receiver:wallet},[withdraw?1000000n:999990n,15n]),
  log(usdc,'Transfer',{from:wallet,to:withdraw?gateway:vaults[vault]},[999990n]),
  log(usdc,'Transfer',{from:wallet,to:evmGasRecipient({feeRoutingVersion:2})},[10n])]}
}
test('unrelated, reverted or incomplete receipts cannot prove a deposit',()=>{
 const r=receipt(false)
 assert.ok(verifyEarn(plan,10n,r))
 assert.equal(verifyEarn(plan,10n,{...r,status:'reverted'}),false)
 assert.equal(verifyEarn(plan,10n,{...r,logs:r.logs.slice(0,2)}),false)
 assert.equal(verifyEarn({...plan,withdraw:true},10n,r),false)
})
const pg=process.env.POCKET_EARN_TEST_PG?new (await import(process.env.POCKET_PGLITE)).PGlite():null
const db=pg??new DatabaseSync(':memory:')
if(pg)test.after(()=>pg.close())
let funding=0,created=0,observed,credited=false,withdraw=false
const deps={fastEnabled:()=>false,
 sql:async(text,args=[])=>{
  if(pg){const r=await pg.query(text,args);return {rows:r.rows,rowCount:r.affectedRows}}
  if(text.startsWith('ALTER TABLE'))text=text.replace(' IF NOT EXISTS','')
  const params=[]
  const stmt=db.prepare(text.replace('default now()', 'default CURRENT_TIMESTAMP').replace(/\$(\d+)/g,(_,n)=>{params.push(args[Number(n)-1]);return '?'}))
  if(text.startsWith('SELECT'))return {rows:stmt.all(...params)}
  return {rowCount:stmt.run(...params).changes}
 },
 rpc:{getBlockNumber:async()=>1n,getChainId:async()=>8453,readContract:async x=>x.functionName==='asset'?usdc:10000000n,
 getTransactionReceipt:async()=>receipt(withdraw),getBlock:async()=>({number:2n,hash,timestamp:1797659256n})},
 readCircleLink:async()=>({privyUserId:owner,chain:'base',purpose:'payment',circleBlockchain:'BASE',circleWalletId:'id',circleWalletAddress:wallet}),
 readEthUsdcRate:async()=>100000000n,canFundBaseEarn:async()=>true,listings:async()=>[info],consumePocketPaymentApproval:async s=>s==='yes',
 cashSend:async(_,b)=>{
  if(b.action==='send-review')return {digest:'digest',payment:'cash-send:123',expiresAt:Date.now()+60000}
  if(b.action==='send-confirm'){funding++;assert.equal(b.destinationChain,'base');assert.equal(b.recipient,wallet);assert.equal(b.credit,gross)}
  return {state:'sent'}
 },
 circle:async()=>({ownedBatchEstimator:async()=>async()=> '0.00001',createCircleGasStationEvmChallenge:async()=>({challengeId:'approval'+(++created)}),readCircleEvmChallenge:async()=>observed}),
 verifyBaseDeposit:async()=>credited
}
const act=(action,b={})=>run(owner,{action,userToken:'test',token:'test',signature:'test',approval:action==='fund'?'yes':'',...b},deps)
test('cancel, resume and expire without double funding',async()=>{
 const {id}=await act('start',{gross,vault,direction:'deposit'})
 await act('fund',{id,recipient:gateway})
 await assert.rejects(act('fund',{id}))
 assert.equal((await act('status',{id})).state,'ready')
 const r=await act('review',{id})
 await assert.rejects(act('confirm',{id,nonce:r.nonce}))
 await db.exec('UPDATE pocket_base_earn_v1 SET expires=0')
 assert.equal((await act('confirm',{id,nonce:r.nonce,approval:'yes'})).state,'expired')
 const fresh=await act('review',{id})
 await act('confirm',{id,nonce:fresh.nonce,approval:'yes'})
 await assert.rejects(act('confirm',{id,nonce:fresh.nonce,approval:'yes'}))
 observed={status:'failed',notSubmitted:true}
 assert.equal((await act('status',{id})).state,'ready')
 assert.equal((await act('overview')).active.id,id)
 await act('review',{id})
 await act('dismiss',{id})
 assert.equal(funding,1)
 assert.equal(created,1)
})
test('withdrawal stays pending until Gateway verifies credit',async()=>{
 withdraw=true
 const {id}=await act('start',{gross,vault,direction:'withdraw'})
 const r=await act('review',{id})
 await act('confirm',{id,nonce:r.nonce,approval:'yes'})
 observed={status:'complete',txHash:hash}
 assert.equal((await act('status',{id})).state,'pending')
 const read=deps.rpc.getTransactionReceipt
 try{
  deps.rpc.getTransactionReceipt=async()=>{throw Object.assign(Error(),{name:'TransactionReceiptNotFoundError'})}
  assert.equal((await act('status',{id})).state,'pending')
  deps.rpc.getTransactionReceipt=async()=>{throw Error('provider failed')}
  await assert.rejects(act('status',{id}),/provider failed/)
 }finally{deps.rpc.getTransactionReceipt=read}
 credited=true
 const result=await act('status',{id})
 assert.equal(result.net,'999990')
 assert.equal(result.ts,1797659256000)
 assert.equal((await act('status',{id})).ts,result.ts)
 assert.equal((await act('overview')).active,null)
 assert.equal(funding,1)
})

test('lifetime earnings include net withdrawals and charge each vault fee once',()=>{
 const one={withdraw:false,gross:'1000000',fee:'100',share_units:'1000'}
 const out={withdraw:true,gross:'550000',fee:'200',share_units:'500'}
 assert.deepEqual(performance([one,out],500n,550000n),{deposited:'1000000',earnings:'99800'})
 assert.deepEqual(performance([one,out,out],0n,0n),{deposited:'1000000',earnings:'99600'})
 assert.equal(performance([one],1000n,999899n).earnings,'-101')
 assert.deepEqual(performance([],0n,0n),{deposited:'0',earnings:'0'})
})
test('external shares and missing settlement history never produce invented earnings',()=>{
 const unknown={deposited:null,earnings:null}
 assert.deepEqual(performance([],20n,20n),unknown)
 assert.deepEqual(performance([{withdraw:false,gross:'10',fee:'1',share_units:null}],10n,10n),unknown)
})

test('withdrawal previews never reserve the account, even after reopening',async()=>{
 const begin=()=>act('start',{gross,vault,direction:'withdraw'})
 const first=await begin()
 const preview=await act('review',{id:first.id})
 assert.equal((await act('overview')).active,null)
 const second=await begin()
 await act('dismiss',{id:first.id})
 assert.equal((await act('confirm',{id:first.id,nonce:preview.nonce,approval:'yes'})).state,'cancelled')
 const r=await act('review',{id:second.id})
 await act('confirm',{id:second.id,nonce:r.nonce,approval:'yes'})
 assert.equal((await act('overview')).active.id,second.id)
 await assert.rejects(begin())
 observed={status:'failed',notSubmitted:true}
 assert.equal((await act('status',{id:second.id})).state,'ready')
 assert.equal((await act('overview')).active,null)
})

test('expired review recovers a lost challenge response without a new payment or signature',async()=>{
 const orig=deps.circle
 const calls=[]
 let found=null
 deps.circle=async()=>({...await orig(),recoverCircleNativeSendChallenge:async({refId})=>{
   assert.equal(refId,calls[0].refId);return found
 },createCircleGasStationEvmChallenge:async p=>{
   calls.push(p);if(calls.length===1)throw Error('lost response')
   return {challengeId:'recovered'}
 }})
 try{
  const {id}=await act('start',{gross,vault,direction:'withdraw'})
  const {nonce}=await act('review',{id})
  assert.equal((await act('confirm',{id,nonce,approval:'yes'})).state,'pending')
  await db.exec('UPDATE pocket_base_earn_v1 SET expires=0')
  assert.equal((await act('status',{id})).state,'approval')
  assert.equal(calls.length,1)
  await assert.rejects(act('resume',{id,nonce}))
  assert.equal((await act('resume',{id,nonce,approval:'yes'})).challengeId,'recovered')
  assert.deepEqual(calls[1],calls[0])
  observed={status:'failed',notSubmitted:true}
  assert.equal((await act('status',{id})).state,'ready')
  const other=await act('start',{gross,vault,direction:'withdraw'})
  const review=await act('review',{id:other.id})
  calls.length=0
  await act('confirm',{id:other.id,nonce:review.nonce,approval:'yes'})
  found='already-issued'
  assert.equal((await act('status',{id:other.id})).state,'pending')
  assert.equal((await act('status',{id:other.id})).state,'ready')
  assert.equal(calls.length,1)
  assert.equal((await act('overview')).active,null)
 }finally{deps.circle=orig}
})
test('amount smaller than the simulated fee returns a typed result without reserving money',async()=>{
 const {id}=await act('start',{gross:'2',vault,direction:'withdraw'})
 assert.equal((await act('review',{id})).state,'too-small')
 assert.equal((await act('overview')).active,null)
 assert.equal((await act('start',{gross:'1',vault,direction:'deposit'})).state,'too-small')
})
import {directHash,directShares,directQuote} from '../api/pocket/base-earn-direct.ts'
const handler='0x16529813203f77e036576666336554a1210dce4d'
const directHashTx='0x'+'3'.repeat(64)
function directProof(){
 const tx=directHashTx
 function log(address,eventName,args,amounts){
  return {address,transactionHash:tx,blockHash:hash,removed:false,topics:encodeEventTopics({abi,eventName,args}),data:encodeAbiParameters(amounts.map(()=>({type:'uint256'})),amounts)}
 }
 return {...receipt(false),transactionHash:tx,logs:[
 log(vaults[vault],'Deposit',{sender:handler,owner:wallet},[1000000n,15n]),
 log(usdc,'Transfer',{from:handler,to:vaults[vault]},[1000000n]),
 log(vaults[vault],'Transfer',{from:'0x'+'0'.repeat(40),to:wallet},[15n])]}
}
test('direct deposit requires matching vault shares and assets',()=>{
 const r=directProof()
 assert.equal(directShares(vault,wallet,1000000n,r),15n)
 for(const l of r.logs)assert.throws(()=>directShares(vault,wallet,1000000n,{...r,logs:r.logs.filter(x=>x!==l)}))
 assert.throws(()=>directShares(vault,gateway,1000000n,r))
 assert.throws(()=>directShares(vault,wallet,1000001n,r))
})
function provider(balances,submit){
 return async(url,opts)=>{
  const body=JSON.parse(opts.body)
  if(url.endsWith('/balances'))return Response.json({token:'USDC',balances:body.sources.map(s=>({...s,balance:balances[s.domain]??'0'}))})
  if(url.includes('/estimate?')){
   const {spec}=body[0]
   return Response.json({body:[{burnIntent:{spec,maxFee:'60000',maxBlockHeight:'100'}}],fees:{token:'USDC',total:'0.06',perIntent:[{transferSpecHash:spec.sourceDomain===5?transferHash(spec):directHash(spec),domain:spec.sourceDomain}]}})
  }
  assert.ok(url.includes('/transfer?'))
  return submit(body)
 }
}
test('select one source, count Solana and distinguish fragmented cash',async()=>{
 const sources=['base','arc'].map(chain=>({address:wallet,chain,walletId:'id'}))
 const quote=b=>directQuote(vault,wallet,gross,sources,provider(b),'sol-address')
 assert.equal((await quote({6:'3',26:'2'})).plan.chain,'base')
 assert.equal((await quote({6:'0.1',26:'2'})).plan.chain,'arc')
 assert.equal((await quote({5:'2'})).state,'solana-cash')
 assert.equal((await quote({6:'0.7',26:'0.7'})).state,'split')
 assert.equal((await quote({6:'0.1'})).state,'insufficient')
})
test('one approval, no duplicate submit, finalized share receipt and reopen',async()=>{
 let submitted=0,approvals=0,settled=false,dispatch
 const d={...deps,readCircleLink:async key=>key===owner+':base'?deps.readCircleLink():null,
 request:provider({6:'3'},batch=>{submitted++;dispatch=batch;return Response.json({transferId:'dummy-id'})}),
 rpc:{...deps.rpc,getCode:async()=>'0xab',readContract:async q=>q.functionName==='isValidSignature'?'0x1626ba7e':deps.rpc.readContract(q),getTransactionReceipt:async()=>directProof()},
 consumePocketPaymentApproval:async token=>{approvals++;return token==='yes'},
 circle:async()=>({readCircleUserWallet:async()=>({id:'id',address:wallet,accountType:'SCA',custodyType:'ENDUSER',state:'LIVE',blockchain:'BASE'})}),
 earnJournal:{start:async args=>{await args.review();await args.submit();return {state:'checking'}},lookup:async()=>settled?{state:'funded',transactions:[directHashTx]}:{state:'checking'}}}
 const a=b=>run(owner,b,d)
 const r=await a({action:'start',direction:'deposit',vault,gross,direct:'1'})
 assert.equal(r.state,'direct')
 const fund={action:'fund',id:r.id,token:r.id,userToken:'demo',approval:'yes',signature:'0xab'}
 await assert.rejects(a({...fund,token:'wrong'}))
 assert.equal((await a(fund)).state,'investing')
 await assert.rejects(a(fund))
 const status={action:'status',id:r.id}
 assert.equal((await a(status)).state,'investing')
 assert.equal((await a({action:'overview'})).active.id,r.id)
 settled=true
 assert.equal((await a(status)).net,gross)
 assert.equal((await a(status)).state,'completed')
 assert.equal((await a({action:'overview'})).active,null)
 assert.deepEqual(dispatch[0].burnIntent,r.quote.data.message)
 assert.equal(submitted,1);assert.equal(approvals,1)
})
import {generateKeyPairSync,sign} from 'node:crypto'
import {PublicKey} from '@solana/web3.js'
test('Solana cash funds the linked Base address once, then resumes the vault after cancellation',async()=>{
 const {privateKey,publicKey}=generateKeyPairSync('ed25519')
 const address=new PublicKey(publicKey.export({type:'spki',format:'der'}).subarray(-32)).toBase58()
 const link={privyUserId:owner,chain:'solana',purpose:'payment',circleBlockchain:'SOL',circleWalletId:'sol',circleWalletAddress:address}
 let message,dispatch,settled=false,count=0,approved=0
 const d={...deps,solanaDelivery:{getBlockHeight:async()=>1,getGenesisHash:async()=>'5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d'},
 readCircleLink:async key=>key===owner+':base'?deps.readCircleLink():key===owner+':solana'?link:null,
 request:provider({5:'3'},batch=>{count++;dispatch=batch;return Response.json({transferId:'mock'})}),
 consumePocketPaymentApproval:async token=>{approved++;return token==='yes'},
 circle:async()=>({...await deps.circle(),readCircleUserWallet:async()=>({id:'sol',address,blockchain:'SOL',custodyType:'ENDUSER',state:'LIVE'}),
 createEarnSolanaSignature:async p=>{message=p.message;return {challengeId:'preview'}}}),
 earnJournal:{start:async args=>{await args.review();await args.submit();return {state:'checking'}},lookup:async()=>settled?{state:'funded',transactions:[hash]}:{state:'checking'}}}
 const a=b=>run(owner,{userToken:'test',...b},d)
 const r=await a({action:'start',direction:'deposit',vault,gross,direct:'1'})
 assert.equal(r.state,'sol-review')
 const id=r.id
 assert.equal((await a({id,action:'sol-approval'})).challengeId,'preview')
 assert.equal(message.length,858)
 assert.equal(count,0)
 assert.equal((await a({action:'overview'})).active,null)
 const fund={action:'fund',id,approval:'yes',signature:'0x'+sign(null,Buffer.from(message.slice(2),'hex'),privateKey).toString('hex')}
 await assert.rejects(a({...fund,signature:'0x'+'00'.repeat(64)}))
 assert.equal(approved,0)
 assert.equal((await a(fund)).state,'sol-funding')
 await assert.rejects(a(fund))
 assert.equal(dispatch[0].burnIntent.spec.destinationRecipient,'0x'+'0'.repeat(24)+wallet.slice(2))
 assert.equal(dispatch[0].burnIntent.spec.hookData,'0x')
 assert.equal((await a({id,action:'status'})).state,'sol-funding')
 settled=true
 assert.equal((await a({id,action:'status'})).state,'ready')
 const review=await a({id,action:'review'})
 assert.equal(review.state,'review')
 await a({id,action:'confirm',approval:'yes',nonce:review.nonce})
 observed={status:'failed',notSubmitted:true}
 assert.equal((await a({id,action:'status'})).state,'ready')
 assert.equal((await a({action:'overview'})).active.id,id)
 assert.equal((await a({id,action:'review'})).state,'review')
 assert.equal(count,1)
 assert.equal(approved,2)
 await a({action:'dismiss',id})
})
import {messenger} from '../api/pocket/gateway-fast-base.ts'
test('Earn withdrawal uses the Fast Gateway return route when ordinary Base top-ups are suspended',async()=>{
 const prev=process.env.POCKET_GATEWAY_BASE_DEPOSIT
 process.env.POCKET_GATEWAY_BASE_DEPOSIT='false'
 try{
 const arc='0x'+'4'.repeat(40),tx='0x'+'5'.repeat(64)
 let credit=false,calls=0
 const d={...deps,fastEnabled:()=>true,
 readCircleLink:async key=>key===owner+':arc-mainnet'?{privyUserId:owner,chain:'arc',purpose:'payment',circleBlockchain:'ARC',circleWalletId:'arc-id',circleWalletAddress:arc}:deps.readCircleLink(),
 fastQuote:async(w,a,arcId,units)=>{assert.equal(w,wallet);assert.equal(a,arc);return {arc:a,arcId,expiry:Date.now()+119000,signedQuote:'0x1234',providerFee:'27000'}},
 fastProof:async row=>{assert.equal(row.credit,'972990');assert.equal(row.fee,'27010');assert.equal(row.fast_plan.arc,arc);return credit?hash:null},
 rpc:{...deps.rpc,getTransactionReceipt:async()=>{
  const r=receipt(true);r.transactionHash=tx
  for(const l of r.logs)l.transactionHash=tx
  Object.assign(r.logs[1],{topics:encodeEventTopics({abi,eventName:'Transfer',args:{from:wallet,to:messenger}}),data:encodeAbiParameters([{type:'uint256'}],[999990n])})
  return r}},
 circle:async()=>({...await deps.circle(),createCircleGasStationEvmChallenge:async p=>{
  const ops=decodeFunctionData({abi:batch,data:p.callData}).args[0]
  assert.equal(ops[0].target.toLowerCase(),vaults[vault])
  assert.equal(ops[3].target.toLowerCase(),messenger)
  calls++
  return {challengeId:'test-fast'}
 }})}
 const a=(action,b)=>run(owner,{action,userToken:'test',...b},d)
 const {id}=await a('start',{direction:'withdraw',vault,gross})
 const r=await a('review',{id})
 assert.equal(r.net,'972990')
 assert.equal((await a('confirm',{id,nonce:r.nonce,approval:'yes'})).state,'approval')
 assert.equal(calls,1)
 observed={status:'complete',txHash:tx}
 assert.equal((await a('status',{id})).state,'pending')
 credit=true
 assert.equal((await a('status',{id})).state,'completed')
 assert.equal((await a('overview',{})).active,null)
 }finally{if(prev===undefined)delete process.env.POCKET_GATEWAY_BASE_DEPOSIT;else process.env.POCKET_GATEWAY_BASE_DEPOSIT=prev}
})
