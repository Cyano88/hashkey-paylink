import assert from 'node:assert/strict'
const {chromium}=await import(process.env.PLAYWRIGHT_MODULE??'file:///C:/Users/USER/AppData/Local/npm-cache/_npx/31e32ef8478fbf80/node_modules/playwright/index.mjs')
const browser=await chromium.launch({channel:'chrome',headless:true})
try{
 const page=await browser.newPage({viewport:{width:1440,height:950}})
 page.setDefaultTimeout(5000)
 const button=name=>page.getByRole('button',{name,exact:true})
 await page.goto('http://127.0.0.1:4319/?appDemo&verification&environment=live&section=setup')
 await button('Payment history').waitFor()
 assert.equal(await button('Search payments').count(),0)
 await page.evaluate(()=>{
  const original=window.fetch
  window.emptyFlashed=false
  new MutationObserver(records=>{
   if(records.some(record=>[...record.addedNodes].some(node=>node.textContent?.includes('Your payments will appear here.'))))window.emptyFlashed=true
  }).observe(document.body,{childList:true,subtree:true})
  window.fetch=async(path,options)=>{
   if(String(path).includes('resource=payments')){
    await new Promise(resolve=>{window.releaseHistory=resolve})
    window.fetch=original
   }
   return original(path,options)
  }
 })
 await button('Payment history').click()
 await page.getByRole('status',{name:'Loading payments'}).waitFor()
 await page.waitForFunction(()=>!!window.releaseHistory)
 await page.evaluate(()=>window.releaseHistory())
 await page.locator('summary.payment-line').first().waitFor()
 assert.equal(await page.evaluate(()=>window.emptyFlashed),false)
 assert.equal(await page.getByLabel('Payment reference',{exact:true}).count(),1)
 await page.locator('summary.payment-line').first().waitFor()
 await page.evaluate(()=>{
  const original=window.fetch
  window.requests=[]
  window.fetch=async(path,init)=>{
   const params=new URL(path,location.origin).searchParams
   if(params.get('resource')!=='payments'||!params.has('network'))return original(path,init)
   window.requests.push(Object.fromEntries(params))
   const found=params.get('cursor')==='page2'
   return Response.json({ok:true,payments:found?[{recordId:'match51',product:'checkout',network:'solana',status:'paid',asset:'USDC',amount:'5',createdAt:new Date().toISOString(),transactions:[],events:[]}]:[],nextCursor:found?null:'page2'})
  }
 })
 await button('All networks').click()
 await button('Solana').click()
 await page.getByText('match51').waitFor()
 for(const [title,item] of [['All tokens','USDC'],['All statuses','Paid'],['All time','Last 7 days']]){
  await button(title).click()
  await page.getByRole('group',{name:title}).getByRole('button',{name:item,exact:true}).click()
  await page.getByText('match51').waitFor()
 }
 await page.waitForFunction(()=>window.requests.at(-1)?.since&&window.requests.at(-1)?.cursor==='page2')
 const last=await page.evaluate(()=>window.requests.at(-1))
 assert.ok(last.projectId&&last.network==='solana'&&last.asset==='USDC'&&last.status==='paid')
 await button('Clear filters').click()
 await page.getByText('pmf_example0',{exact:true}).waitFor()
 await page.setViewportSize({width:320,height:820})
 await button('All tokens').click()
 await page.keyboard.press('Escape')
 assert.equal(await button('All tokens').getAttribute('aria-expanded'),'false')
 assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false)
 console.log('PASS single payment search, sparse history continuation, combined filters, reset, keyboard dismissal and mobile width')
}finally{await browser.close()}
