import assert from 'node:assert/strict'
import {createDeveloperSupportHandler} from '../api/developer-support.ts'
const {chromium}=await import(process.env.PLAYWRIGHT_MODULE??'file:///C:/Users/USER/AppData/Local/npm-cache/_npx/31e32ef8478fbf80/node_modules/playwright/index.mjs')
let store={cases:{}},n=0
const handler=createDeveloperSupportHandler({
 profiles:async()=>undefined,identity:async()=>({userId:'fixture-user',email:'fixture@example.test'}),
 owner:async(_req,id)=>({id,ownerId:'fixture-user',name:'Example app',email:'fixture@example.test'}),
 now:()=>Date.now(),uuid:()=>String(++n),workspace:()=> 'merchant',
 read:async()=>structuredClone(store),mutate:fn=>(store=fn(structuredClone(store)))
})
const browser=await chromium.launch({channel:'chrome',headless:true})
try{
 const page=await browser.newPage()
 page.setDefaultTimeout(5000)
 const errors=[]
 page.on('pageerror',e=>errors.push(e.message))
 await page.addInitScript(()=>{
   const native=window.fetch.bind(window)
   let value=native
   Object.defineProperty(window,'fetch',{get:()=>value,set:next=>{value=(path,opts)=>String(path).includes('developer-support')?native(path,opts):next(path,opts)}})
 })
 await page.route('**/api/developer-support*',async route=>{
  const request=route.request()
  const response={statusCode:200,setHeader(){},status(n){this.statusCode=n;return this},json(body){this.body=body;return this}}
  await handler({method:request.method(),query:Object.fromEntries(new URL(request.url()).searchParams),body:request.postDataJSON(),headers:request.headers()},response)
  await route.fulfill({status:response.statusCode,json:response.body})
 })
 await page.goto('http://127.0.0.1:4319/?environment=live&section=apps')
 const button=name=>page.getByRole('button',{name,exact:true})
 await button('Open support chat').click()
 const dialog=page.getByRole('dialog',{name:'Hash PayLink assistant'})
 await dialog.getByText('Automated replies').waitFor()
 await button('Account & verification').waitFor()
 for(const width of [320,390,1440]){
   await page.setViewportSize({width,height:width===320?640:850})
   const box=await dialog.boundingBox()
   assert.ok(box.x>=0&&box.x+box.width<=width)
   await dialog.screenshot({path:'output/playwright/developer-assistant-'+width+'.png'})
 }
 await button('Account & verification').click()
 await button('Personal or business verification').click()
 await page.getByText(/complete Basic/).waitFor()
 assert.equal(await page.locator('input[type=email]').count(),0)
 await button('Messages').click()
 const history=page.getByRole('dialog',{name:'All your conversations'})
 await history.getByText(/complete Basic/).waitFor()
 await history.screenshot({path:'output/playwright/dev-inbox.png'})
 await button('Start new conversation').click()
 await button('Account & verification').waitFor()
 await button('Messages').click()
 await history.getByText(/complete Basic/).click()
 await button('Talk to us').click()
 await page.getByText('Waiting for our team.').waitFor()
 const stored=Object.values(store.cases)
 assert.equal(stored.length,1)
 assert.equal(stored[0].customer.email,'fixture@example.test')
 await page.keyboard.press('Escape')
 await button('Open support chat').waitFor()
 assert.deepEqual(errors,[])
 console.log('PASS assistant topics, verification guidance, handoff and dismissal on synthetic data')
}finally{await browser.close()}
