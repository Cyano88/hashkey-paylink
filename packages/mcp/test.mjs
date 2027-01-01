import {test} from 'node:test'
import assert from 'node:assert/strict'
import {Client} from '@modelcontextprotocol/sdk/client/index.js'
import {StdioClientTransport} from '@modelcontextprotocol/sdk/client/stdio.js'
import {resolve} from 'node:path'
import {fileURLToPath} from 'node:url'
import {spawnSync} from 'node:child_process'
const entry=process.env.MCP_TEST_ENTRY?resolve(process.env.MCP_TEST_ENTRY):fileURLToPath(new URL('./server.mjs',import.meta.url))
test('live credentials refused',()=>{
 const p=spawnSync(process.execPath,[entry,'--portal'],{env:{HASHPAYLINK_TEST_KEY:'hpl_live_example'},encoding:'utf8'})
 assert.equal(p.status,1)
 assert.match(p.stderr,/sandbox key/)
 assert.doesNotMatch(p.stderr,/hpl_live_example/)
})
test('client handshake and isolated payment lifecycle',async t=>{
 const client=new Client({name:'test',version:'1'})
 t.after(()=>client.close())
 await client.connect(new StdioClientTransport({command:process.execPath,args:[entry],env:{HASHPAYLINK_TEST_KEY:'ignored'}}))
 const call=(name,args={})=>client.callTool({name,arguments:args})
 const ok=async(...a)=>{const r=await call(...a);assert.ok(!r.isError,r.content[0].text);return r.structuredContent}
 assert.equal((await client.listTools()).tools.length,6)
 const start=await ok('get_started')
 assert.equal(start.mode,'local session')
 for(const [network,assets] of Object.entries(start.networks))for(const asset of assets){
  const p=await ok('create_test_payment',{title:'Test',amount:'2',reference:network+asset,network,asset})
  assert.equal((await ok('get_test_payment',{id:p.id})).asset,asset)
 }
 const order={title:'Test',amount:'10',reference:'abc',channel:'marketplace',commissionBps:250}
 const {id}=await ok('create_test_payment',order)
 assert.equal((await ok('create_test_payment',order)).id,id)
 for(const extra of [{amount:'20'},{network:'solana',reference:'new'},{reference:'other',action:'create-key'}])
  assert.ok((await call('create_test_payment',{...order,...extra})).isError)
 assert.ok((await call('release_earnings',{id})).isError)
 assert.equal((await ok('simulate_payment',{id,status:'paid'})).business.total,'10.1')
 assert.equal((await ok('release_earnings',{id})).business.balances[0].available,'9.75')
 for(const status of ['reserved','failed'])assert.equal((await ok('simulate_withdrawal',{id,status})).business.payout,status)
 assert.equal((await ok('get_test_payment',{id})).business.balances[0].available,'9.75')
 const p=await ok('create_test_payment',{...order,reference:'xyz'})
 await ok('simulate_payment',{id:p.id,status:'paid'})
 await ok('release_earnings',{id:p.id})
 await ok('simulate_withdrawal',{id:p.id,status:'reserved'})
 assert.equal((await ok('simulate_withdrawal',{id:p.id,status:'settled'})).business.balances[0].paid,'9.75')
})
test('portal checks capabilities, rejects redirects and filters metadata',async t=>{
 const client=new Client({name:'test',version:'1'})
 t.after(()=>client.close())
 const mock=`
 globalThis.fetch=async(url,init)=>{
  if(url.origin!=='https://app.hashpaylink.com'||url.pathname!=='/api/developer-projects'||url.searchParams.get('resource')!=='sandbox'||init.headers['x-api-key']!==process.env.HASHPAYLINK_TEST_KEY||init.redirect!=='error')throw Error('request mismatch')
  const base={ok:true,environment:'test',simulated:true}
  if(url.searchParams.get('view')==='capabilities')return Response.json({...base,businessSimulation:1})
  return Response.json({...base,checkout:{...base,id:'test_chk_'+'1'.repeat(32),network:'base',asset:'USDC',status:'pending',amount:'1',secret:'hidden'}})
 }`
 const preload='data:text/javascript,'+encodeURIComponent(mock)
 await client.connect(new StdioClientTransport({command:process.execPath,args:['--import',preload,entry,'--portal'],env:{HASHPAYLINK_TEST_KEY:'hpl_test_'+'1'.repeat(64)+'_'+'2'.repeat(64)}}))
 assert.equal((await client.callTool({name:'get_started',arguments:{}})).structuredContent.mode,'portal')
 const reply=await client.callTool({name:'create_test_payment',arguments:{title:'Test',amount:'1',reference:'portal'}})
 assert.equal(reply.structuredContent.status,'pending')
 assert.doesNotMatch(JSON.stringify(reply),/hidden/)
})
