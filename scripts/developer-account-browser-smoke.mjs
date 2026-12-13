import assert from 'node:assert/strict'
const {chromium}=await import('file:///C:/Users/USER/AppData/Local/npm-cache/_npx/31e32ef8478fbf80/node_modules/playwright/index.mjs')
const browser=await chromium.launch({channel:'chrome',headless:true})
try{
 const page=await browser.newPage({viewport:{width:1920,height:1080}}),errors=[];page.on('pageerror',e=>errors.push(e.message))
 await page.goto('http://127.0.0.1:4319/?environment=live&section=apps')
 await page.getByRole('heading',{name:'Apps',exact:true}).waitFor()
 await page.evaluate(()=>{
  const original=window.fetch
  window.greetings=[]
  new MutationObserver(()=>{
   const text=document.querySelector('.account-heading h1')?.textContent
   if(text)window.greetings.push(text)
  }).observe(document.body,{subtree:true,childList:true,characterData:true})
  window.fetch=async(url,options)=>{
   if(String(url).includes('resource=profile')){
    await new Promise(resolve=>{window.releaseProfile=resolve})
    window.fetch=original
    return Response.json({ok:true,profile:{name:'Onoja Example'}})
   }
   return original(url,options)
  }
 })
 await page.getByRole('button',{name:'Home',exact:true}).click()
 await page.locator('.account-heading h1[aria-busy=true]').waitFor()
 await page.locator('.account-payment').first().waitFor()
 await page.evaluate(()=>window.releaseProfile())
 await page.getByRole('heading',{name:'Hello, Onoja',exact:true}).waitFor()
 assert.deepEqual(await page.evaluate(()=>[...new Set(window.greetings)]),['Hello, Onoja'])
 await page.getByRole('heading',{name:'Recent payments',exact:true}).waitFor()
 assert.equal(await page.getByRole('region',{name:'Account setup'}).getByText(/Builder demo|Funding demo/).count(),0)
 assert.equal(await page.getByRole('region',{name:'Account setup'}).getByRole('button').count(),3)
 const nav=page.getByRole('navigation',{name:'Account navigation'})
 async function navigate(name){
  const menu=page.getByRole('button',{name:'Menu',exact:true})
  if(page.viewportSize().width<1024 && await menu.getAttribute('aria-expanded')==='false')await menu.click()
  await nav.getByRole('button',{name,exact:true}).click()
  if(name==='Apps')await page.getByRole('heading',{name:'Apps',exact:true}).waitFor()
 }
 assert.deepEqual(await nav.getByRole('button').allTextContents(),['Home','Apps','Team invitations'])
 assert.equal(await nav.getByRole('link',{name:'Docs'}).getAttribute('href'),'https://docs.hashpaylink.com')
 assert.equal(await page.getByRole('navigation',{name:'Project navigation'}).count(),0)
 const rail=page.locator('main.portal-console>aside')
 assert.equal(await rail.evaluate(el=>{
  const left=el.getBoundingClientRect(),right=el.nextElementSibling.getBoundingClientRect()
  return left.left===0&&left.top===0&&left.height===innerHeight&&left.right===right.left&&right.top===0&&
    right.right===document.documentElement.clientWidth&&[el,el.nextElementSibling].every(node=>getComputedStyle(node).borderRadius==='0px')
 }),true)
 await page.locator('.account-payment').first().waitFor()
 assert.ok(await page.locator('.account-payment').filter({hasText:'Builder demo'}).count()>0)
 assert.equal(await page.locator('.account-payment').filter({hasText:'Funding demo'}).count(),0) // Another business profile must not leak into this activity list.
 await page.getByRole('button',{name:'Your profile',exact:true}).click()
 await page.getByLabel('Full name',{exact:true}).fill('Emmanuel Onoja')
 await page.getByRole('button',{name:'Save changes',exact:true}).click()
 await page.getByText('Profile saved.',{exact:true}).waitFor()
 await page.getByRole('button',{name:'Close profile',exact:true}).click()
 await page.getByRole('heading',{name:'Hello, Emmanuel',exact:true}).waitFor()
 await page.screenshot({path:'output/playwright/account-home-desktop.png',fullPage:true})
 await page.locator('.account-payment').first().click()
 assert.equal(new URL(page.url()).searchParams.get('section'),'activity')
 await page.getByRole('button',{name:'Back to apps',exact:true}).click()
 await page.getByRole('heading',{name:'Apps',exact:true}).waitFor()
 assert.equal(await page.getByRole('navigation',{name:'Project navigation'}).count(),0)
 await page.getByRole('button',{name:/Builder demo/}).click()
 await page.getByRole('button',{name:'Settings',exact:true}).click()
 assert.equal(await page.getByText('Public business profile',{exact:true}).count(),0)
 await page.getByLabel('Project name',{exact:true}).fill('Unsaved app name')
 await navigate('Home');await page.getByRole('dialog',{name:'Discard changes?'}).getByRole('button',{name:'Keep editing',exact:true}).click()
 assert.equal(await page.getByLabel('Project name',{exact:true}).inputValue(),'Unsaved app name')
 await navigate('Home');await page.getByRole('dialog',{name:'Discard changes?'}).getByRole('button',{name:'Discard changes',exact:true}).click()
 await page.getByRole('heading',{name:'Recent payments',exact:true}).waitFor()
 for(const dark of [false,true]){await page.evaluate(d=>document.documentElement.classList.toggle('dark',d),dark);for(const width of [1920,390,320]){await page.setViewportSize({width,height:900});await navigate('Home');await page.getByRole('heading',{name:'Recent payments',exact:true}).waitFor();assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);await page.screenshot({path:`output/playwright/account-home-${width}-${dark?'dark':'light'}.png`,fullPage:true})}}

 await navigate('Apps')
 await page.evaluate(()=>{const original=window.fetch;window.fetch=async(input,init)=>String(input).includes('resource=payments')?Response.json({ok:false,error:'Unavailable'},{status:503}):original(input,init)})
 await navigate('Home')
 await page.getByRole('alert').filter({hasText:'Activity is unavailable right now.'}).waitFor()
 assert.equal(await page.locator('.account-payment').count(),0)
 assert.equal(await page.getByText('No payments yet',{exact:true}).count(),0)
 await navigate('Apps')
 await page.goto('http://127.0.0.1:4319/?environment=live&section=businesses')
 await page.getByRole('heading',{name:'Recent payments',exact:true}).waitFor()
 assert.equal(await page.getByText('Verified businesses',{exact:true}).count(),0)
 await page.goto('http://127.0.0.1:4319/?empty&environment=live&section=home')
 await page.getByRole('heading',{name:'No payments yet',exact:true}).waitFor()
 assert.deepEqual(errors,[])
 console.log('PASS Home aggregation, app context/back, retired directory fallback, dirty guard, edge alignment and light/dark responsive layouts.')
}finally{await browser.close()}
