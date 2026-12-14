import {build} from 'esbuild'
import {mkdir,readFile,writeFile} from 'node:fs/promises'
import {resolve,extname,sep} from 'node:path'
import {createServer} from 'node:http'
import {spawnSync} from 'node:child_process'
import assert from 'node:assert/strict'
const root=process.cwd(),out=resolve('output/playwright/builder-guide-preview');await mkdir(out,{recursive:true})
await build({stdin:{contents:`import React from 'react';import{createRoot}from'react-dom/client';import DocsApp from './src/surfaces/DocsApp';import BuilderQuickstart from './src/developer/BuilderQuickstart';import{ThemeProvider}from'./src/lib/ThemeContext';createRoot(document.getElementById('root')).render(<ThemeProvider>{location.pathname==='/console'?<main style={{maxWidth:900,margin:'auto',padding:24}}><BuilderQuickstart returnOrigin="https://shop.example" hasFunding={true}/></main>:<DocsApp/>}</ThemeProvider>);`,loader:'tsx',resolveDir:root},outfile:resolve(out,'app.js'),bundle:true,format:'esm',platform:'browser',jsx:'automatic',define:{'process.env.NODE_ENV':'"development"'},plugins:[{name:'raw-code',setup(b){b.onResolve({filter:/\?raw$/},a=>({path:resolve(a.resolveDir,a.path.slice(0,-4)),namespace:'raw-code'}));b.onLoad({filter:/.*/,namespace:'raw-code'},async a=>({contents:'export default '+JSON.stringify(await readFile(a.path,'utf8')),loader:'js'}))}}]})
await writeFile(resolve(out,'hash-logo-transparent.png'),await readFile('public/hash-logo-transparent.png'))
const css=spawnSync(process.execPath,['node_modules/tailwindcss/lib/cli.js','-i','src/index.css','-o',resolve(out,'styles.css')],{encoding:'utf8'});if(css.status!==0)throw Error(css.stderr)
await writeFile(resolve(out,'index.html'),'<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/styles.css"></head><body><div id="root"></div><script type="module" src="/app.js"></script></body></html>')
const server=createServer(async(req,res)=>{try{let file=resolve(out,'.'+new URL(req.url,'http://localhost').pathname);if(!file.startsWith(out+sep)||!extname(file))file=resolve(out,'index.html');res.setHeader('Content-Type',({'.js':'text/javascript','.css':'text/css','.html':'text/html'})[extname(file)]||'application/octet-stream');res.end(await readFile(file))}catch{res.statusCode=404;res.end()}});await new Promise(r=>server.listen(0,'127.0.0.1',r))
const{chromium}=await import('file:///C:/Users/USER/AppData/Local/npm-cache/_npx/31e32ef8478fbf80/node_modules/playwright/index.mjs');const browser=await chromium.launch({channel:'chrome',headless:true})
try{const page=await browser.newPage(),errors=[];page.on('pageerror',e=>errors.push(e.message));const base='http://127.0.0.1:'+server.address().port
 for(const width of[320,390,1280])for(const dark of[false,true]){
  await page.setViewportSize({width,height:844});await page.goto(base+'/docs/getting-started');await page.getByRole('heading',{name:'Accept your first payment',exact:true}).waitFor();await page.evaluate(d=>document.documentElement.classList.toggle('dark',d),dark)
  assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'Guide overflow at '+width)
  await page.locator('header img').evaluate(img=>img.decode());assert(await page.locator('header img').evaluate(img=>img.naturalWidth>0));
  await page.screenshot({path:'output/playwright/docs-brand-'+width+'-'+(dark?'dark':'light')+'.png'});
  for(const title of['Who does what?','4. Receive and verify a webhook','5. Confirm the order on your server','7. Test before you launch'])assert.equal(await page.getByRole('heading',{name:title,exact:true}).count(),1)
  await page.locator('summary').filter({hasText:'Show complete server helper module'}).click();assert((await page.locator('pre').allTextContents()).some(t=>t.includes('export function verifyWebhook')))
  assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'Expanded example overflow')
  if(width===390&&!dark)await page.screenshot({path:'output/playwright/builder-guide-mobile.png'})
  await page.goto(base+'/console');await page.getByRole('heading',{name:'Connect your app'}).waitFor();assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'Console overflow');assert.equal(await page.getByRole('heading',{name:'1. Server only'}).count(),1);assert.equal(await page.getByRole('heading',{name:'2. Browser only'}).count(),1)
  const serverCode=await page.locator('pre').first().innerText()
  for(const currency of ['NGN',null]){
   const sent=await page.evaluate(async({code,currency})=>{let captured;const order={description:'Fixture order',amount:currency?'2000.00':'1.50',attemptKey:'order:fixture:1',...(currency?{currency}:{})};const AsyncFunction=Object.getPrototypeOf(async function(){}).constructor;await new AsyncFunction('order','process','fetch',code)(order,{env:{HASHPAYLINK_API_KEY:'fixture-only'}},async(url,options)=>{captured={url,body:JSON.parse(options.body),idempotency:options.headers['Idempotency-Key']};return {ok:true,json:async()=>({ok:true,checkoutId:'chks_'+'a'.repeat(24),checkoutUrl:'/pay/c/chks_'+'a'.repeat(24)})}});return captured},{code:serverCode,currency})
   assert.equal(sent.body.currency,currency||undefined);assert.equal(sent.body.amount,currency?'2000.00':'1.50');assert.equal(sent.idempotency,'order:fixture:1');assert.equal(sent.body.paymentSelection,'stablecoins')
  }

 }
 await page.goto(base+'/docs');await page.getByRole('link',{name:'Integrate hosted checkout'}).click();await page.getByRole('heading',{name:'Accept your first payment'}).waitFor()
 const routes=['/docs','/docs/getting-started','/docs/api','/docs/funding','/docs/pocket','/docs/pocket/pay','/docs/pocket/transfers','/docs/pocket/exchange','/docs/pocket/stocks','/docs/pocket/earn','/docs/pocket/esim','/docs/pocket/local-payments','/docs/pocket/gifts','/docs/pocket/collect','/docs/pocket/account','/docs/environment','/docs/security','/docs/compliance','/docs/terms','/docs/business-agreement','/docs/privacy','/docs/account-deletion'];
 for(const width of [390,1280]){
  await page.setViewportSize({width,height:900});
  await page.goto(base+'/docs/business-agreement')
  await page.getByRole('heading',{name:'Hash PayLink Business Agreement',exact:true}).waitFor({timeout:6000})
  assert.equal(await page.locator('main').getByText('10. Acceptance and updates',{exact:true}).count(),1)
  for(const path of routes){await page.goto(base+path);await page.locator('main h1').waitFor();assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),path+' overflows');assert.equal(await page.locator('aside nav > div').count(),3);}
  await page.goto(base+'/docs');await page.screenshot({path:'output/playwright/docs-reorganized-'+width+'.png',fullPage:true});
  await page.goto(base+'/docs/pocket');await page.screenshot({path:'output/playwright/pocket-expanded-'+width+'.png',fullPage:true});
 }
 await page.setViewportSize({width:390,height:844});await page.getByRole('button',{name:'Open documentation navigation'}).click();await page.getByRole('link',{name:'Pay a business',exact:true}).click();await page.getByRole('heading',{name:'Pay a business',exact:true}).waitFor();
 for(const old of ['/docs/0g-storage','/docs/0g-storage/agent-verify','/docs/access-mode/api','/docs/chains/arc','/docs/multi-payer','/docs/payment-links','/docs/streampay']){await page.goto(base+old);await page.waitForURL(base+'/docs');await page.getByRole('heading',{name:'Build your business on Hash PayLink'}).waitFor();}
 await page.goto(base+'/docs/sdk');await page.getByRole('heading',{name:'Accept your first payment',exact:true}).waitFor();
 await page.goto(base+'/docs/api');assert(!/Arc Agreements|0G verification|Legacy compatibility|Solana relay|Agent wallet path/.test(await page.locator('main').innerText()));
 await page.goto(base+'/docs/compliance');assert((await page.locator('main').innerText()).includes('Business review, saved settings and payment-route activation are separate steps'));
 await page.goto(base+'/docs/pocket/stocks');assert((await page.locator('main').innerText()).includes('free transfers are not available'));
 await page.goto(base+'/docs/pocket/earn');assert((await page.locator('main').innerText()).includes('Services → Earn'));
 await page.goto(base+'/docs/pocket/esim');assert((await page.locator('main').innerText()).includes('My eSIMs'));
 await page.goto(base+'/docs/pocket/account');assert((await page.locator('main').innerText()).includes('Coming soon preview'));
 await page.goto(base+'/docs/pocket/collections');await page.waitForURL(base+'/docs/pocket/transfers');assert.equal(await page.getByRole('link',{name:'Collections',exact:true}).count(),0);
 assert.deepEqual(errors,[]);console.log('PASS actual docs and console guide at 320/390/1280, light/dark, expandable real sample, separated browser/server code, three navigation groups, all 21 pages, removed-route redirects, mobile menu, bank boundary and no page errors.')
}finally{await browser.close();await new Promise(r=>server.close(r))}
