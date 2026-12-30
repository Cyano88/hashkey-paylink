import test from 'node:test'
import assert from 'node:assert/strict'
import {createHash,randomBytes} from 'node:crypto'
import {decodeFunctionData,parseAbi,encodeEventTopics,encodeAbiParameters,padHex} from 'viem'
import {multiAuthorization} from '../../api/pocket/gateway-multi.mjs'
import {multiJournal} from '../../api/pocket/gateway-multi-journal.mjs'
import {transferHash} from '../../api/pocket/gateway-delivery.mjs'
import {serviceCashAllowed,serviceDetails,serviceDelivery,serviceNeverSent} from '../../api/pocket/gateway-service-payment.ts'
import {refundBatch} from '../../api/pocket/gateway-service-refund.ts'
import {verifyServiceRefund} from '../../api/pocket/gateway-deposit-proof.ts'
import {token,gateway} from '../../api/pocket/gateway-fast-base.ts'

const payer='0x'+'1'.repeat(40),treasury='0x'+'2'.repeat(40),arc='0x'+'3'.repeat(40)
const hash='0x'+'4'.repeat(64),blockHash='0x'+'5'.repeat(64)
test('service dispatch is bound to the quote, authorized once and recovered from journal',async()=>{
 const {PGlite}=await import(process.env.POCKET_PGLITE||'@electric-sql/pglite')
 const db=new PGlite()
 try{
 const query=(sql,args)=>db.query(sql,args)
 const journal=multiJournal(query)
 for(const domain of [6,26]){
  const kind=domain===26?'esim':'bill'
  const item={id:kind,ownerId:'u',payerWallet:payer,treasuryAddress:treasury,amountUsdc:'2',quoteExpiresAt:Date.now()+120000,
    price:{total:'2'},expiresAt:Date.now()+120000,payer,treasury}
  const service={kind,item}
  const order={...serviceDetails(service),owner:'u',state:'review',kind,destinationDomain:6}
  let digest='',pin=false,posts=0,authorized=0
  const client={getChainId:async()=>8453,getBlockNumber:async()=>100n,getCode:async()=>'0x12',
    readContract:async({args})=>args[0]===digest?'0x1626ba7e':'0xffffffff'}
  const auth=multiAuthorization({pilotOwner:'u',servicePayment:true,sourceDomain:domain,secret:randomBytes(32),journal,
   clients:{base:client,arc:{...client,getChainId:async()=>5042}},readPayment:async()=>order,
   readLink:async key=>{
    const chain=key==='u:base'?'base':key==='u:arc-mainnet'?'arc':''
    return chain?{chain,privyUserId:'u',purpose:'payment',circleWalletId:chain,circleBlockchain:chain.toUpperCase(),circleWalletAddress:chain==='arc'?arc:payer}:null
   },
   readWallet:async(_,id)=>({id,address:id==='arc'?arc:payer,blockchain:id.toUpperCase(),custodyType:'ENDUSER',state:'LIVE',accountType:'SCA'}),
   authorize:async()=>{if(!pin)return false;authorized++;item.serviceCash={domain,revision:order.revision,authorizedAt:Date.now()};return true},
   request:async(url,o)=>{
    const b=JSON.parse(o.body)
    if(url.endsWith('/balances'))return Response.json({token:'USDC',balances:b.sources.map(s=>({...s,balance:'5'}))})
    if(url.includes('/estimate?'))return Response.json({fees:{token:'USDC',total:'0.001',perIntent:b.map(x=>({domain,transferSpecHash:transferHash(x.spec)}))},
      body:b.map(({spec})=>({burnIntent:{spec,maxBlockHeight:'130',maxFee:'1000'}}))})
    posts++
    assert.equal(b[0].burnIntent.spec.destinationRecipient,padHex(treasury))
    throw Error('lost response')
   }})
  const review=await auth.prepare('u',order.payment)
  digest=review.legs[0].digest
  const confirm=()=>auth.confirm('u',order.payment,review.token,[{domain,signature:'0xab'}])
  await assert.rejects(confirm)
  pin=true
  order.total='3000000'
  await assert.rejects(confirm)
  order.total='2000000'
  assert.equal(posts,0)
  await Promise.all([confirm(),confirm()])
  await confirm()
  assert.equal(authorized,1)
  assert.equal(posts,1)
  item.state='awaiting_payment'
  assert.equal(await serviceNeverSent(service,query),false)
  assert.equal(await serviceDelivery(service,query),null)
  await query('UPDATE pocket_gateway_multi_v1 SET due=NULL,transactions=$1,active_owner=NULL,base_lock=NULL,arc_lock=NULL WHERE payment=$2',[JSON.stringify([hash]),order.payment])
  assert.equal(await serviceDelivery(service,query),hash)
  item.ownerId='other'
  await assert.rejects(serviceDelivery(service,query))
 }
 }finally{await db.close()}
})
test('service refund grants exact allowance, deposits for payer, clears allowance',()=>{
 const abi=parseAbi(['function executeBatch((address target,uint256 value,bytes data)[] calls)',
  'function approve(address,uint256)','function depositFor(address,address,uint256)'])
 const [calls]=decodeFunctionData({abi,data:refundBatch(payer,'2.000001')}).args
 assert.deepEqual(calls.map(c=>c.target.toLowerCase()),[token,token,gateway,token])
 assert.deepEqual(calls.map(c=>decodeFunctionData({abi,data:c.data}).args.map(x=>typeof x==='string'?x.toLowerCase():x)),
  [[gateway,0n],[gateway,2000001n],[token,payer,2000001n],[gateway,0n]])
 assert.throws(()=>refundBatch(payer,'0'))
})
test('refund waits for the exact recipient, treasury, canonical block and Gateway indexing',async()=>{
 const abi=parseAbi(['event Deposited(address indexed token,address indexed depositor,address indexed sender,uint256 value)',
   'event Transfer(address indexed from,address indexed to,uint256 value)'])
 const log=(address,eventName,args)=>({address,topics:encodeEventTopics({abi,eventName,args}),
  data:encodeAbiParameters([{type:'uint256'}],[2000001n]),transactionHash:hash,blockHash,removed:false})
 const logs=[log(token,'Transfer',{from:treasury,to:gateway}),log(gateway,'Deposited',{token,depositor:payer,sender:treasury})]
 const client={getChainId:async()=>8453,getTransactionReceipt:async()=>({transactionHash:hash,blockHash,blockNumber:100n,status:'success',logs}),
  getBlock:async()=>({number:100n,hash:blockHash})}
 let processedHeight='99'
 const check=(wallet=payer,sender=treasury,credit='2000001')=>verifyServiceRefund(wallet,sender,credit,hash,client,
  async()=>Response.json({domains:[{domain:6,network:'Mainnet',chain:'Base',walletContract:{address:gateway},processedHeight}]}))
 assert.equal(await check(),false)
 processedHeight='100'
 assert.equal(await check(),true)
 assert.equal(await check(arc),false)
 assert.equal(await check(payer,arc),false)
 assert.equal(await check(payer,treasury,'2000000'),false)
 logs[0].removed=true
 assert.equal(await check(),false)
})

test('pilot access requires the configured authenticated account',()=>{
 const hash=createHash('sha256').update('tester').digest('hex')
 assert.equal(serviceCashAllowed('tester',hash),true)
 for(const [user,selector] of [['other',hash],['',hash],['tester','*'],['tester',''],['tester',hash+','+hash]])assert.equal(serviceCashAllowed(user,selector),false)
})
