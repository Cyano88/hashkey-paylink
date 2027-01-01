import {build} from 'esbuild'
import assert from 'node:assert/strict'
import {createDeveloperSandboxHandler} from '../api/developer-sandbox.ts'
const {chromium}=await import(process.env.PLAYWRIGHT_MODULE||'playwright')
const stores=new Map()
const handler=createDeveloperSandboxHandler(async()=>({userId:'fixture_owner'}),{
 read:async k=>structuredClone(stores.get(k)),
 mutate:async(k,update)=>{const value=update(structuredClone(stores.get(k)));stores.set(k,value);return value}
})
const bundle=await build({stdin:{contents:"import {createRoot} from 'react-dom/client';import Panel from './src/developer/SandboxPanel';import Agent from './src/developer/ConnectAgent';createRoot(document.body).render(location.search==='?production'?<Agent app={{id:'dev_12345678',checkoutMode:'human',productionAccess:true,settlementStatus:'ready',capabilities:['hosted_checkout']}}/>:<Panel/>)",loader:'tsx',resolveDir:process.cwd()},bundle:true,loader:{'.svg':'dataurl'},jsx:'automatic',write:false,plugins:[{name:'fixture',setup(b){
 b.onResolve({filter:/^@privy-io\/react-auth$/},()=>({path:'auth',namespace:'mock'}))
 b.onLoad({filter:/.*/,namespace:'mock'},()=>({contents:"export const usePrivy=()=>({getAccessToken:async()=>'fixture'})"}))
}}]})
const browser=await chromium.launch({channel:'chrome',headless:true})
try{
 const p=await browser.newPage({viewport:{width:390,height:844}})
 p.setDefaultTimeout(5000)
 await p.route('**/*',async route=>{
  const request=route.request(),url=new URL(request.url())
  if(url.origin!=='https://sandbox.invalid')return route.abort()
  if(url.pathname==='/')return route.fulfill({body:'<body></body>',contentType:'text/html'})
  if(url.pathname!=='/api/developer-projects')return route.abort()
  const res={code:200,status(n){this.code=n;return this},json(v){this.payload=v}}
  await handler({method:request.method(),headers:request.headers(),query:Object.fromEntries(url.searchParams),body:request.postDataJSON()},res)
  // Simulate an older server returning retired records before supported payments.
  if(res.payload?.payments)res.payload.payments.unshift({id:'test_chk_retired',environment:'test',simulated:true,network:'xlayer',asset:'USDT',amount:'1.50',title:'Sandbox release check - no funds',status:'paid'})
  await route.fulfill({status:res.code,json:res.payload})
 })
 await p.goto('https://sandbox.invalid/')
 await p.addScriptTag({content:bundle.outputFiles[0].text})
 const click=name=>p.getByRole('button',{name,exact:true}).click()
 await p.getByText('Connect AI agent',{exact:true}).click()
 for(const [name,match] of [['Codex','codex mcp add'],['Claude Code','claude mcp add'],['Cursor','mcpServers']]){
  await click(name)
  if(name==='Cursor')await p.getByText('Advanced',{exact:true}).click()
  await p.locator('details code').filter({hasText:match}).waitFor()
  await p.locator('details button img').evaluateAll(async images=>Promise.all(images.map(i=>i.decode())))
 }
 assert.match(await p.getByText('Open in Cursor').getAttribute('href'),/^cursor:/)
 assert.equal(await p.locator('a[download]').count(),0)
 await p.getByText('Connect AI agent',{exact:true}).click()
 await click('Marketplace')
 await p.getByLabel('Amount',{exact:true}).fill('10')
 await click('Create test payment')
 await click('Simulate paid')
 await p.getByText('Seller / 9.75 USDC pending').waitFor()
 await click('Simulate release')
 await p.getByText('Commission / 0.25 USDC available').waitFor()
 await p.getByText('Seller / 9.75 USDC available').waitFor()
 assert.equal(await p.getByText('Sandbox release check - no funds').count(),0)
 assert.equal(stores.size,1)
 assert.equal(await p.getByText('Production on Render').count(),0)
 await p.goto('https://sandbox.invalid/?production')
 await p.addScriptTag({content:bundle.outputFiles[0].text})
 await p.getByText('Connect AI agent',{exact:true}).click()
 await p.getByText('Production on Render',{exact:true}).click()
 const service=p.getByLabel('Render backend service ID')
 await service.fill('srv-invalid;extra')
 await p.getByRole('alert').waitFor()
 assert.equal(await p.getByText(/Run prepare_render_setup/).count(),0)
 await service.fill('srv-exampleservice')
 await p.getByText(/Run prepare_render_setup .*allowCreate false/).waitFor()
 await p.getByLabel('Allow checkout creation').check()
 await p.getByText(/Run prepare_render_setup .*allowCreate true/).waitFor()
 assert.equal(stores.size,1)
 console.log('PASS real sandbox panel to in-memory handler and marketplace ledger, no external calls')
}finally{await browser.close()}
