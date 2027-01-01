import {test} from 'node:test'
import assert from 'node:assert/strict'
import {verifiedMarketOwner,createCashReview, deriveMarketWallet} from '../api/pocket/polymarket-cash.ts'
const base = '0x'+'1'.repeat(40), market = '0x'+'2'.repeat(40), owner = '0x'+'3'.repeat(40)
const link = {circleWalletId:'abc',privyUserId:'a',chain:'base',purpose:'payment',circleBlockchain:'BASE',circleWalletAddress:base}
const fund = {direction:'fund',amountUnits:'2000000'}
async function run(body, replace={}) {
  const calls=[]
  const handler=createCashReview({enabled:()=>true,identity:async()=> 'a',link:async()=>link,
    baseMinimum:async()=>2,cashMinimum:async()=>2,marketOwner:async()=>owner,deriveMarketWallet:async a=>{assert.equal(a,owner);return market},
    quote:async q=>{calls.push(q);return {quoteId:'test',estToTokenBaseUnit:'999998'}},...replace})
  const res={code:200,setHeader(k,v){assert.equal(v,'no-store')},status(n){this.code=n;return this},
    sendStatus(n){this.code=n},json(x){this.body=x}}
  await handler({method:'POST',body},res)
  return {...res,calls}
}
test('fund estimates go to derived wallet, withdrawal estimates to linked Base only',async()=>{
  const f=await run(fund)
  const w=await run({direction:'withdraw',amountUnits:'2000000'})
  for(const r of [f,w]){assert.equal(r.code,200);assert.equal(r.body.estimateOnly,true);assert.equal(r.calls.length,1)}
  assert.equal(f.calls[0].recipientAddress,market)
  assert.equal(w.calls[0].recipientAddress,base)
  assert.equal(f.calls[0].fromChainId,'8453')
  assert.equal(w.calls[0].fromChainId,'137')
  assert.equal(w.calls[0].toTokenAddress,f.calls[0].fromTokenAddress)
  assert.equal(f.calls[0].toTokenAddress,w.calls[0].fromTokenAddress)
  assert.equal(w.body.destination,'USDC')
  assert.equal(f.body.destination,'pUSD')
})
test('reject substituted destinations, malformed inputs and subminimum deposits before quoting',async()=>{
  for(const patch of [{recipientAddress:owner},{direction:'send'},{fromChainId:1},
    ...['0','1.00','-1','1999999','1e6',2000000,null].map(amountUnits=>({amountUnits}))]){
    const r=await run({...fund,...patch})
    assert.ok([400,422].includes(r.code));assert.equal(r.calls.length,0)
  }
})
test('fail closed on disabled endpoint, invalid identity, account mismatch and incomplete estimates',async()=>{
  assert.equal((await run(fund,{enabled:()=>false})).code,404)
  assert.equal((await run(fund,{identity:async()=>''})).code,401)
  for(const patch of [{privyUserId:'b'},{purpose:'agent'},{chain:'arc'},{circleBlockchain:'SOL'},{circleWalletAddress:market}]){
    const r=await run(fund,{link:async()=>({...link,...patch})})
    assert.equal(r.code,409);assert.equal(r.calls.length,0)
  }
  for(const q of [null,{}, {quoteId:'x',estToTokenBaseUnit:'0'}])
    assert.equal((await run(fund,{quote:async()=>q})).code,503)
})
test('official SDK derives a wallet without signatures', {skip:!process.env.LIVE_POLY_READ},async()=>{
  const address=await deriveMarketWallet(owner)
  assert.match(address,/^0x[0-9a-f]{40}$/i);assert.notEqual(address,owner)
})
test('wallet cache coalesces only the same owner and expires, failed reads retry',async()=>{
  const {cachedDerivation}=await import('../api/pocket/polymarket-cash.ts')
  let count=0,now=0
  const read=cachedDerivation(async a=>{count++;if(count===1)throw Error('offline');return a},()=>now)
  await assert.rejects(read(owner))
  await Promise.all([read(owner),read(owner)])
  assert.equal(count,2)
  assert.equal(await read(base),base)
  now=60001
  await read(owner)
  assert.equal(count,4)
})
test('offline CTF and Exchange V3 buy and sell use the deposit wallet and carry the exact builder code',async()=>{
  const {OrderBuilder,SignatureTypeV2,Side}=await import('@polymarket/clob-client-v2')
  const {createWalletClient,http}=await import('viem')
  const {generatePrivateKey,privateKeyToAccount}=await import('viem/accounts')
  const {polygon}=await import('viem/chains')
  const client=createWalletClient({account:privateKeyToAccount(generatePrivateKey()),chain:polygon,transport:http('http://127.0.0.1:1')})
  let domain
  const sign=client.signTypedData.bind(client)
  client.signTypedData=async args=>{domain=args.domain;return sign(args)}
  const builder=new OrderBuilder(client,137,SignatureTypeV2.POLY_1271,market)
  const builderCode='0x'+'ab'.repeat(32)
  for(const [version,negRisk,address] of [
    [2,false,'0xE111180000d2663C0091e4f400237545B87B996B'],
    [2,true,'0xe2222d279d744050d28e00520010520000310F59'],
    [3,false,'0xe3333700cA9d93003F00f0F71f8515005F6c00Aa']
  ])for(const side of [Side.BUY,Side.SELL]){
    domain=undefined
    const order=await builder.buildOrder({tokenID:'123',price:0.5,size:10,side,builderCode},{tickSize:'0.01',negRisk},version)
    assert.equal(domain.version,String(version))
    assert.equal(domain.verifyingContract.toLowerCase(),address.toLowerCase())
    assert.equal(order.builder,builderCode)
    assert.equal(order.signer,market)
    assert.equal(order.maker,market)
    assert.equal(order.signatureType,SignatureTypeV2.POLY_1271)
    assert.ok(order.signature.length>132)
    assert.equal(order.side,side)
  }
})
import {positions,createPositions} from '../api/pocket/polymarket-positions.ts'
test('v2 positions preserve zero, missing PnL, long IDs and cursor',async()=>{
  const row={proxy_wallet:market,condition_id:'0x'+'ab'.repeat(32),token_id:'9'.repeat(70),title:'Test',outcome:'Up',status:'OPEN',current_value:0,realized_pnl:-1}
  const page={data:[row],pagination:{has_more:true,next_cursor:'opaque+/='}}
  const r=await positions(market,'current','prev',async url=>{
    assert.equal(url.pathname,'/v2/positions')
    assert.equal(url.searchParams.get('user'),market)
    assert.equal(url.searchParams.get('cursor'),'prev')
    assert.equal(url.searchParams.has('offset'),false)
    return Response.json(page)
  })
  assert.equal(r.items[0].token,row.token_id)
  assert.equal(r.items[0].value,0)
  assert.equal(r.items[0].unrealizedPnl,null)
  assert.equal(r.next,page.pagination.next_cursor)
  await assert.rejects(positions(owner,'current','',async()=>Response.json(page)))
  await assert.rejects(positions(market,'current',r.next,async()=>Response.json(page)))
  await assert.rejects(positions(market,'current','',async()=>Response.json([row])))
})
test('transfer accounts can read positions without legacy quotes but must authenticate',async()=>{
  const key='POCKET_POLYMARKET_TRANSFERS', quotes='POCKET_POLYMARKET_QUOTES'
  const previous=[process.env[key],process.env[quotes]]
  try{
    delete process.env[quotes]
    delete process.env[key]
    const req={method:'GET',query:{view:'current',cursor:''}}
    const res={setHeader(){},sendStatus:n=>n,json:x=>x}
    const handler=createPositions({identity:async()=>''})
    assert.equal(await handler(req,res),404)
    process.env[key]='true'
    assert.equal(await handler(req,res),401)
    const read=createPositions({identity:async()=> 'a',marketOwner:async()=>owner,
      deriveMarketWallet:async()=>market,positions:async()=>({items:[],next:null})})
    assert.deepEqual(await read(req,res),{ok:true,items:[],next:null})
  }finally{
    ;[key,quotes].forEach((k,i)=>{if(previous[i]===undefined)delete process.env[k];else process.env[k]=previous[i]})
  }
})
test('positions bind the authenticated wallet and reject client wallet substitutions',async()=>{
  const handler=createPositions({enabled:()=>true,identity:async()=> 'a',marketOwner:async()=>owner,
    deriveMarketWallet:async()=>market,positions:async(address,view)=>{
      assert.equal(address,market);assert.equal(view,'closed');return {items:[],next:null}
    }})
  const res={setHeader(){},sendStatus:n=>n,json:x=>x}
  assert.equal(await handler({method:'GET',query:{user:base}},res),400)
  assert.equal((await handler({method:'GET',query:{view:'closed'}},res)).ok,true)
})
test('live v2 current and closed pages using public docs example', {skip:!process.env.LIVE_POLY_READ},async()=>{
  const account='0x983eedfbd75803602e4a6e6ea9aab6dc6b9c6748'
  for(const view of ['current','closed']){
    const first=await positions(account,view,'')
    if(first.next)await positions(account,view,first.next)
  }
})

test('only a verified Circle signer tied to the current Pocket user and Base wallet can resolve a market wallet',async()=>{
 const proof={userId:'a',baseId:'abc',baseAddress:base,provider:'circle',owner,verified:true}
 assert.equal(verifiedMarketOwner('a',link,proof),owner)
 for(const bad of [undefined,...[{verified:false},{userId:'b'},{baseId:'other'},{baseAddress:market},{provider:'privy'},{owner:'0x0'}].map(x=>({...proof,...x}))])
   assert.throws(()=>verifiedMarketOwner('a',link,bad))
 const result=await run(fund,{marketOwner:id=>verifiedMarketOwner(id,link,undefined)})
 assert.equal(result.code,409)
 assert.deepEqual(result.calls,[])
})

test('withdrawal enforces the current pUSD source minimum',async()=>{
 const r=await run({direction:'withdraw',amountUnits:'1999999'})
 assert.equal(r.code,422)
 assert.equal(r.calls.length,0)
})

test('Positions retry a gateway outage once with the same deadline, never retry denied or throttled reads',async()=>{
 const account='0x983eedfbd75803602e4a6e6ea9aab6dc6b9c6748'
 const signals=[]
 const result=await positions(account,'current','',async(_,init)=>{
  signals.push(init.signal)
  return signals.length===1?new Response(null,{status:502}):Response.json({data:[],pagination:{has_more:false}})
 })
 assert.equal(signals.length,2)
 assert.equal(signals[0],signals[1])
 assert.deepEqual(result,{items:[],next:null})
 for(const status of [403,429,503,504]){
  let count=0
  await assert.rejects(positions(account,'closed','',async()=>{count++;return new Response(null,{status,headers:status===503?{'Retry-After':'10'}:{}})}))
  assert.equal(count,status===504?2:1)
 }
})

test('portfolio exposes SELL only for current supported open rounds',async()=>{
 const {intervals}=await import('../api/pocket/polymarket-board.ts')
 const w=intervals(Date.now()).find(x=>x.asset==='BTC'&&x.minutes===5)
 const row={proxy_wallet:market,condition_id:'0x'+'ab'.repeat(32),token_id:'8'.repeat(70),title:'BTC',outcome:'Up',status:'OPEN',current_size:6.05,slug:w.slug}
 const data=[row,{...row,status:'REDEEMABLE'},{...row,redeemable:true},{...row,slug:'btc-updown-5m-1'},{...row,current_size:0}]
 const page=await positions(market,'current','',async()=>Response.json({data,pagination:{has_more:false}}))
 assert.equal(page.items[0].marketTicker,w.ticker)
 assert.equal(page.items[0].closesAt,w.closesAt)
 assert.ok(page.items.slice(1).every(x=>!x.marketTicker))
})

test('expired ETH round ignores stale mark and requires a final result',async()=>{
 const condition='0x'+'ab'.repeat(32)
 const data=[{proxy_wallet:market,condition_id:condition,token_id:'11',title:'Ethereum',slug:'eth-updown-15m-1798458300',outcome:'Up',status:'REDEEMABLE',current_size:117.3333,current_value:0.05866665,current_price:0.0005}]
 const lookup=async(closed)=>positions(market,'current','',async url=>Response.json(url instanceof URL?{data,pagination:{has_more:false}}:{
  condition_id:condition,closed,accepting_orders:false,tokens:[{token_id:'11',outcome:'Up',winner:false,price:0},{token_id:'12',outcome:'Down',winner:true,price:1}]}))
 const waiting=await lookup(false)
 assert.equal(waiting.items[0].status,'AWAITING')
 assert.equal(waiting.items[0].value,null)
 assert.equal((await lookup(true)).items[0].value,0)
 data[0].token_id='12';data[0].outcome='Down'
 assert.equal((await lookup(true)).items[0].value,117.3333)
})
