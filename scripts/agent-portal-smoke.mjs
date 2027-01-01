// Run against scripts/developer-portal-preview.mjs with the same DEVELOPER_PREVIEW_PORT.
import assert from 'node:assert/strict'
const {chromium}=await import(process.env.PLAYWRIGHT_MODULE||'playwright')
const browser=await chromium.launch({channel:'chrome',headless:true,ignoreDefaultArgs:['--disable-popup-blocking']})
try{
const p=await browser.newPage()
p.on('pageerror',e=>console.log(e.message.slice(0,90)))
p.setDefaultTimeout(5000)
const home='http://127.0.0.1:'+(process.env.DEVELOPER_PREVIEW_PORT||'4319')+'/'
let hits=0
await p.context().route('http://127.0.0.1:4260/**',r=>{hits++;return r.fulfill({body:'Callback received'})})
for(const mode of ['success','desktop','blocked','expired']){
const before=hits;await p.setViewportSize({width:mode==='desktop'?1440:390,height:845})
await p.goto(home+'mcp/authorize?id=demo')
await p.getByText('Demo store',{exact:true}).click()
assert.equal(await p.locator('main img[src*="hash-logo"]').count(),1)
await p.evaluate(mode=>{

 let tries=0
 window.fetch=async(_,opt)=>{
 const {action}=JSON.parse(opt.body)
 if(action==='approve')return Response.json({redirect:'http://127.0.0.1:4260/callback?code=fixture'})
 if(mode==='expired')return Response.json({},{status:400})
 return Response.json({connected:++tries===2})
 }
},mode)
if(mode==='blocked')await p.evaluate(()=>{document.querySelector('iframe[title="Local agent callback"]').contentWindow.open=()=>null})
await p.getByRole('button',{name:'Allow sandbox access'}).click()
if(mode==='blocked')await p.waitForURL('http://127.0.0.1:4260/**')
else if(mode==='expired')await p.getByRole('alert').waitFor()
else{
await p.waitForTimeout(500)
if(await p.getByText('Codex connected').count())throw Error('premature success')
await p.getByText('Codex connected').waitFor()
assert.equal(await p.locator('main img[src*="hash-logo"]').count(),0)
await p.getByText('Back to Hash PayLink').click()
await p.waitForURL(home+'?environment=test')
}
await p.waitForTimeout(550);if(hits!==before+1)throw Error('callback count '+hits);if(p.context().pages().length!==1)throw Error('popup stayed open');console.log(mode,p.context().pages().map(t=>t.url().split('?')[0]))
}
await p.goto(home+'?environment=test')
const row=p.getByText('Connect AI agent',{exact:true})
await row.waitFor()
await p.evaluate(()=>{
const orig=window.fetch;window.fetch=async(path,opt)=>path==='/api/mcp/consent'?Response.json({ok:true,connections:['Codex','Cursor'].map((name,id)=>({name,id:String(id),profile:'Demo store',expiresAt:Date.now()+86400000}))}):orig(path,opt)})
await row.click()
await p.getByRole('button',{name:'Disconnect',exact:true}).first().click()
await p.getByText('Confirm disconnect').click()
await p.getByText('Agent disconnected.').waitFor()
assert.equal(await p.getByRole('button',{name:'Disconnect',exact:true}).count(),1)
assert.equal(await p.evaluate(()=>document.body.scrollWidth),390)
}finally{await browser.close()}
