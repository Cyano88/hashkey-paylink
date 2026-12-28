import test from 'node:test'
import assert from 'node:assert/strict'
import {randomBytes} from 'node:crypto'
import {generatePrivateKey,privateKeyToAccount} from 'viem/accounts'
import {marketLogin,tradingSnapshot} from '../api/pocket/polymarket-credentials.ts'

async function fixture(){
 const signer=privateKeyToAccount(generatePrivateKey())
 const owner={id:'alice',walletId:'dedicated',address:signer.address}
 const timestamp=String(Math.floor(Date.now()/1000))
 const signature=await signer.signTypedData({domain:{name:'ClobAuthDomain',version:'1',chainId:137},
  primaryType:'ClobAuth',types:{ClobAuth:[{name:'address',type:'address'},{name:'timestamp',type:'string'},{name:'nonce',type:'uint256'},{name:'message',type:'string'}]},
  message:{address:owner.address,timestamp,nonce:0n,message:'This message attests that I control the given wallet'}})
 const proof={timestamp,signature}
 const rows=new Map(),calls=[],key=randomBytes(32).toString('hex')
 const db={read:async k=>rows.get(k),write:async(k,f)=>{rows.set(k,f(rows.get(k)));return rows.get(k)}}
 const request=async(url,init)=>{
  assert.equal(init.redirect,'error')
  assert.equal(init.headers.POLY_ADDRESS,owner.address)
  assert.ok(url.startsWith('https://clob.polymarket.com/'))
  const path=new URL(url).pathname
  calls.push(init.method+path)
  if(path==='/auth/derive-api-key'&&!db.exists)return Response.json({error:'Could not derive api key!'},{status:400})
  if(path==='/auth/ban-status/closed-only'){
   assert.equal(init.headers.POLY_API_KEY,'fixture-key')
   assert.ok(!init.headers.POLY_NONCE)
   return Response.json({closed_only:false})
  }
  return Response.json({apiKey:'fixture-key',passphrase:'fixture-pass',secret:'ZmFrZQ=='})
 }
 return {owner,rows,calls,db,proof,key,run:(p=proof,r=request,w=owner,k=key)=>marketLogin(w,p,db,r,k),inspect:w=>marketLogin(w??owner,undefined,db,request,key)}
}
test('create once, verify L2, recover encrypted session across devices and reject cross-account copies',async()=>{
 const f=await fixture()
 assert.equal(await f.inspect(),'needed')
 assert.equal(await f.run(),'saved')
 assert.deepEqual(f.calls,['GET/auth/derive-api-key','POST/auth/api-key','GET/auth/ban-status/closed-only'])
 const [[index,row]]=f.rows
 assert.ok(row.sealed&&!JSON.stringify(row).includes('fixture'))
 assert.equal(await f.inspect(),'saved')
 assert.equal(await f.run(),'saved')
 assert.equal(f.calls.length,3)
 assert.equal(await f.inspect({...f.owner,id:'bob'}),'needed')
 assert.equal(await f.inspect({...f.owner,walletId:'other'}),'needed')
 f.db.read=async()=>row
 assert.equal(await f.inspect({...f.owner,id:'bob'}),'unavailable')
 assert.equal(await f.run(undefined,undefined,undefined,randomBytes(32).toString('hex')),'unavailable')
 assert.ok(!index.includes('alice'))
})
test('invalid proof, missing key and unrelated 400 cannot create credentials',async()=>{
 const f=await fixture()
 assert.equal(await f.run({...f.proof,timestamp:'1000000000'}),'unavailable')
 assert.equal(await f.run((await fixture()).proof),'unavailable')
 assert.equal(await f.run(undefined,undefined,undefined,''),'unavailable')
 assert.equal(f.calls.length,0)
 let count=0
 assert.equal(await f.run(undefined,async()=>{count++;return Response.json({error:'invalid'},{status:400})}),'rejected')
 assert.equal(count,1)
})
test('lost response recovers by derivation after lease, concurrent requests issue one creation',async()=>{
 const f=await fixture()
 const results=await Promise.all([f.run(),f.run()])
 assert.ok(results.includes('saved'))
 assert.equal(f.calls.filter(c=>c.startsWith('POST')).length,1)
 const g=await fixture()
 assert.equal(await g.run(undefined,async()=>{throw Error()}),'unavailable')
 assert.equal(await g.run(),'busy')
 for(const row of g.rows.values())row.until=0
 g.db.exists=true
 assert.equal(await g.run(),'saved')
 assert.ok(g.calls.every(c=>c.startsWith('GET')))
})

test('Trading snapshot uses only signed GETs for deposit collateral and close-only status',async()=>{
 const f=await fixture()
 const calls=[]
 const spender='0xe3333700cA9d93003F00f0F71f8515005F6c00Aa'
 let response={balance:'2500000',allowances:{[spender]:'1000000'},secret:'must never leave server'}
 const request=async(url,init)=>{
  assert.equal(init.method,'GET')
  assert.equal(init.headers.POLY_ADDRESS,f.owner.address)
  assert.equal(init.headers.POLY_API_KEY,'fixture-key')
  assert.equal(init.redirect,'error')
  calls.push(url)
  if(url==='https://clob.polymarket.com/auth/ban-status/closed-only')return Response.json({closed_only:true})
  assert.equal(url,'https://clob.polymarket.com/balance-allowance?asset_type=COLLATERAL&signature_type=3')
  return Response.json(response)
 }
 const read=(owner=f.owner,protocol='v2')=>tradingSnapshot(owner,protocol,f.db,request,f.key)
 assert.deepEqual(await read(),{state:'setup'})
 assert.equal(await f.run(),'saved')
 assert.deepEqual(await read({...f.owner,id:'bob'}),{state:'setup'})
 assert.equal(calls.length,0)
 assert.deepEqual(await read(),{state:'checked',protocol:'v2',closedOnly:true,balanceUnits:'2500000',approvedUnits:'0'})
 assert.equal(calls.length,2)
 assert.equal((await read(f.owner,'v1')).approvedUnits,'0')
 await assert.rejects(read(f.owner,'__proto__'))
 response.allowances[spender.toLowerCase()]='2'
 await assert.rejects(read())
 response={balance:'-1',allowances:{}}
 await assert.rejects(read())
})
test('BUY and SELL account reads keep secrets server-only and query the correct V2 asset and spender',async()=>{
 const f=await fixture()
 assert.equal(await f.run(),'saved')
 const wallet='0x'+'3'.repeat(40)
 const spender='0xe3333700ca9d93003f00f0f71f8515005f6c00aa'
 let side='SELL',balance='5000000',approval=balance,closed=true,expires=Date.now()+60000
 const requests=[]
 const request=async(url,o)=>{
  assert.equal(o.method,'GET')
  assert.equal(o.headers.POLY_API_KEY,'fixture-key')
  assert.equal(o.redirect,'error')
  const u=new URL(url)
  assert.equal(u.origin,'https://clob.polymarket.com')
  requests.push(u.pathname)
  if(u.pathname==='/auth/ban-status/closed-only')return Response.json({closed_only:closed})
  if(u.pathname==='/data/orders')return Response.json({data:[],next_cursor:'LTE='})
  assert.equal(u.pathname,'/balance-allowance')
  assert.equal(u.searchParams.get('asset_type'),side==='BUY'?'COLLATERAL':'CONDITIONAL-V2')
  assert.equal(u.searchParams.get('token_id'),side==='BUY'?null:'12')
  assert.equal(u.searchParams.get('signature_type'),'3')
  return Response.json({balance,allowances:{[spender]:approval},secret:'never-return'})
 }
 const read=()=>tradingSnapshot(f.owner,'v2',f.db,request,f.key,{wallet,input:{side}},async()=>({side,asset:'12',required:'5000000',expires}))
 const result=await read()
 assert.equal(result.reason,'checked')
 assert.doesNotMatch(JSON.stringify(result),/fixture-key|never-return/)
 assert.equal(requests.length,3)
 approval='0'
 assert.equal((await read()).reason,'approval')
 balance='0'
 assert.equal((await read()).reason,'insufficient')
 side='BUY'
 assert.equal((await read()).reason,'closeOnly')
 closed=false
 assert.equal((await read()).reason,'insufficient')
 balance='5000000'
 approval=balance
 assert.equal((await read()).reason,'approval')
 approval=String(2n**256n-1n)
 assert.equal((await read()).reason,'checked')
 expires=0
 await assert.rejects(read(),/expired/)
})

test('order transport signs scoped requests and never treats duplicate errors as rejection',async()=>{
 const {orderTransport}=await import('../api/pocket/polymarket-credentials.ts')
 const f=await fixture()
 await f.run()
 const calls=[]
 const api=await orderTransport(f.owner,f.db,async(url,init)=>{
  calls.push({url,init})
  return Response.json({error:calls.length===1?'INVALID_ORDER_DUPLICATED':'FOK_ORDER_NOT_FILLED_ERROR'},{status:400})
 },f.key)
 const body={orderType:'FOK',order:{side:'BUY'},deferExec:false}
 assert.equal(await api.post(body,Date.now()-1),'expired')
 assert.equal(calls.length,0)
 assert.equal(await api.post(body,Date.now()+5000),undefined)
 assert.equal(await api.post(body,Date.now()+5000),'unfilled')
 assert.throws(()=>api.order('../order'))
 await assert.rejects(api.order('0x'+'3'.repeat(64)))
 await assert.rejects(api.trades('market','12','MA=='))
 assert.equal(calls.length,4)
 assert.equal(calls[0].url,'https://clob.polymarket.com/order')
 assert.equal(calls[0].init.method,'POST')
 assert.deepEqual(JSON.parse(calls[0].init.body),{...body,postOnly:false,owner:'fixture-key'})
 assert.equal(calls[3].url,'https://clob.polymarket.com/data/trades?market=market&asset_id=12&next_cursor=MA%3D%3D')
 for(const {init} of calls){
  assert.equal(init.redirect,'error')
  assert.equal(init.headers.POLY_ADDRESS,f.owner.address)
  assert.ok(init.headers.POLY_SIGNATURE)
 }
})

test('Max uses uncommitted funds, reserves buy fees and never rounds above the balance',async()=>{
 const {affordableUnits}=await import('../api/pocket/polymarket-order-check.ts')
 for(const rate of [0n,10000n,50000n,70000n,123456n]){
  for(const balance of [0n,1n,999999n,1050000n,1050001n,30500000n,9007199254740993n]){
   const reserved=balance/7n
   const cap=affordableUnits(balance,reserved,'BUY',rate)
   const cost=amount=>amount+(amount*rate+999999n)/1000000n
   assert.equal(cap%10000n,0n)
   assert.ok(cost(cap)<=balance-reserved)
   assert.ok(cost(cap+10000n)>balance-reserved)
   assert.equal(affordableUnits(balance,reserved,'SELL',rate),(balance-reserved)/10000n*10000n)
  }
 }
 assert.equal(affordableUnits(1000000n,2000000n,'BUY',0n),0n)
})
test('capacity reads only the linked wallet, with close-only and reservations enforced',async()=>{
 const f=await fixture()
 await f.run()
 const wallet='0x'+'3'.repeat(40)
 let closed=false
 for(const side of ['BUY','SELL']){
  const request=async(url,init)=>{
   assert.equal(init.method,'GET')
   const u=new URL(url)
   if(u.pathname==='/data/orders')return Response.json({data:[{id:'held',maker_address:wallet,asset_id:'12',side,order_type:'GTC',status:'LIVE',original_size:'2',size_matched:'0',price:'0.50'}],next_cursor:'LTE='})
   if(u.pathname==='/auth/ban-status/closed-only')return Response.json({closed_only:closed})
   assert.equal(u.searchParams.get('asset_type'),side==='BUY'?'COLLATERAL':'CONDITIONAL-V2')
   return Response.json({balance:'11500000',allowances:{}})
  }
  const read=()=>tradingSnapshot(f.owner,'v2',f.db,request,f.key,{wallet,input:{side},capacity:true},async()=>{throw Error('unexpected quote')},async()=>({asset:'12',side,rate:'50000',condition:'fixture',closesAt:Date.now()/1000+60}))
  closed=false
  const permission=()=>tradingSnapshot(f.owner,'v2',f.db,request,f.key,{wallet,input:{side,...(side==='BUY'?{spend:'2000000'}:{shares:'2000000'})},permission:true},async()=>{throw Error('permission must not quote a moving order book')},async()=>({asset:'12',side,rate:'50000',condition:'fixture',closesAt:Date.now()/1000+60}))
  assert.deepEqual(await permission(),{state:'permission',reason:'approval'})
  assert.equal((await read()).units,side==='BUY'?'10000000':'9500000')
  closed=true
  assert.equal((await permission()).reason,side==='BUY'?'closeOnly':'approval')
  assert.equal((await read()).units,side==='BUY'?'0':'9500000')
 }
})

test('documented FOK misses are terminal, ambiguous or conflicting replies never are',async()=>{
 const {orderTransport}=await import('../api/pocket/polymarket-credentials.ts')
 const f=await fixture();await f.run()
 const full="order couldn't be fully filled. FOK orders are fully filled or killed."
 const error='FOK orders are filled or killed'
 for(const [status,data,expected] of [
  [403,{error:'Trading restricted in your region'},'rejected'],[403,{error:'Forbidden',success:true},undefined],
  [403,{error:'duplicate order'},undefined],[403,{error:'Forbidden',orderID:'accepted'},undefined],
  [403,{error:'Forbidden',status:'matched'},undefined],[429,{error:'rate limit'},undefined],
  [400,{error:full},'unfilled'],[200,{ok:false,message:full},'unfilled'],
  [400,{error:full,tradeIds:['match']},undefined],[400,{error:full,ok:true},undefined],
  [400,{error:full,message:'duplicate'},undefined],[400,{error:full,status:'matched'},undefined],
  [400,{error:full,order_id:'other'},undefined],[400,{error:full,transactionHashes:['tx']},undefined],
  [500,{error},'unfilled'],[500,{error:"order couldn't be fully filled. FOK orders are filled or killed."},'unfilled'],[400,{error:'there are no matching orders'},'unfilled'],
  [400,{error:'not enough balance / allowance'},'rejected'],
  [500,{error:'order timed out'},undefined],[400,{error:'order abc is invalid. Duplicated.'},undefined],
  [500,{error,orderID:'id'},undefined],[500,{error,success:true},undefined],[200,{success:true},undefined]
 ]){
  const api=await orderTransport(f.owner,f.db,async()=>Response.json(data,{status}),f.key)
  assert.equal(await api.post({orderType:'FOK',order:{}},Date.now()+5000),expected)
 }
})

test('edge denial ends only a refused POST, never a failed status lookup',async()=>{
 const {orderTransport}=await import('../api/pocket/polymarket-credentials.ts')
 const f=await fixture();await f.run()
 const api=await orderTransport(f.owner,f.db,async()=>new Response('<html>Forbidden</html>',{status:403}),f.key)
 assert.equal(await api.post({orderType:'FOK',order:{}},Date.now()+5000),'rejected')
 await assert.rejects(api.order('0x'+'1'.repeat(64)),/status unavailable/)
})

// In-memory feasibility check only. No device handoff or network request.
test('a direct CLOB request needs reusable user fields even when the HMAC secret stays on the server',async()=>{
 const {orderTransport}=await import('../api/pocket/polymarket-credentials.ts')
 const f=await fixture()
 await f.run()
 const captured=[]
 const transport=await orderTransport(f.owner,f.db,async(url,init)=>{
  captured.push({url,headers:new Headers(init.headers),body:init.body})
  throw new Error('offline simulator')
 },f.key)
 for(const side of ['BUY','SELL']){
  await assert.rejects(transport.post({orderType:'FOK',order:{side},deferExec:false},Date.now()+5000),/offline simulator/)
 }
 assert.equal(captured.length,2)
 for(const {url,headers,body} of captured){
  assert.equal(url,'https://clob.polymarket.com/order')
  assert.equal(headers.get('poly_api_key'),'fixture-key')
  assert.equal(headers.get('poly_passphrase'),'fixture-pass')
  assert.equal(JSON.parse(body).owner,'fixture-key')
  assert.ok(headers.get('poly_signature'))
  assert.ok(!JSON.stringify([Object.fromEntries(headers),body]).includes('ZmFrZQ=='))
  assert.equal(headers.has('authorization'),false)
 }
 assert.notEqual(captured[0].headers.get('poly_signature'),captured[1].headers.get('poly_signature'))
})

// Offline boundary model only. No HTTP endpoint exports these fields.
// The mock receiver checks request binding with the SDK and throwaway fixture credentials.
for(const side of ['BUY','SELL'])test(side+' device handoff: only the exact approved order can be authenticated',async()=>{
 const {orderTransport}=await import('../api/pocket/polymarket-credentials.ts')
 const {createL2Headers}=await import('@polymarket/clob-client-v2')
 const {createWalletClient,http}=await import('viem')
 const {polygon}=await import('viem/chains')
 const f=await fixture()
 await f.run()
 const signer=createWalletClient({account:f.owner.address,chain:polygon,transport:http()})
 const fixtureCreds={key:'fixture-key',secret:'ZmFrZQ==',passphrase:'fixture-pass'}
 const approved={orderType:'FOK',deferExec:false,order:{side,tokenId:'42',maker:'0x'+'3'.repeat(40),
   makerAmount:'1000000',takerAmount:'2000000',builder:'0x'+'1'.repeat(64)}}
 let packet
 const api=await orderTransport(f.owner,f.db,async(url,init)=>{
  packet={url,method:init.method,headers:init.headers,body:init.body}
  return Response.json({success:true})
 },f.key)
 await api.post(approved,Date.now()+5000)
 assert.ok(packet)
 assert.ok(!JSON.stringify(packet).includes(fixtureCreds.secret))
 const headers=packet.headers
 const receiver=async p=>{
  if(p.url!=='https://clob.polymarket.com/order'||p.method!=='POST'||p.headers.POLY_ADDRESS!==f.owner.address)return false
  const reference=await createL2Headers(signer,fixtureCreds,{method:p.method,requestPath:'/order',body:p.body},Number(p.headers.POLY_TIMESTAMP))
  return Object.entries(reference).every(([name,value])=>p.headers[name]===String(value))
 }
 assert.equal(await receiver(packet),true)
 for(const changes of [{makerAmount:'2000000'},{tokenId:'43'},{maker:'0x'+'5'.repeat(40)},
    {builder:'0x'+'2'.repeat(64)},{side:side==='BUY'?'SELL':'BUY'}]){
  const altered=JSON.parse(packet.body)
  Object.assign(altered.order,changes)
  assert.equal(await receiver({...packet,body:JSON.stringify(altered)}),false)
 }
 assert.equal(await receiver({...packet,body:packet.body+' '}),false)
 assert.equal(await receiver({...packet,headers:{...headers,POLY_ADDRESS:'0x'+'9'.repeat(40)}}),false)
 assert.equal(await receiver({...packet,url:'https://example.invalid/order'}),false)
 // Identical bytes still authenticate. Request authentication alone is NOT a one-use guarantee.
 assert.equal(await receiver(packet),true)
})

test('duplicate exchange replies require reconciliation even alongside a rejection code',async()=>{
 const {orderTransport}=await import('../api/pocket/polymarket-credentials.ts')
 const f=await fixture()
 await f.run()
 for(const data of [{error:'order 0x'+'a'.repeat(64)+' is invalid. Duplicated.'},
   {error:'invalid signature. duplicate order'}, {error:'INVALID_ORDER_MIN_SIZE',code:'INVALID_ORDER_DUPLICATED'}]){
  const api=await orderTransport(f.owner,f.db,async()=>Response.json(data,{status:400}),f.key)
  let reason
  const result=await api.post({orderType:'FOK',order:{}},Date.now()+5000,(_http,kind)=>{reason=kind})
  assert.equal(result,undefined)
  assert.equal(reason,'duplicate')
 }
})
