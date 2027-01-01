import assert from 'node:assert/strict'
import {build} from 'esbuild'
import {readFileSync,mkdirSync} from 'node:fs'
import {createRequire} from 'node:module'
import {checkoutTestCss} from './checkout-test-css.mjs'
const require=createRequire(import.meta.url)
const {chromium}=require(process.env.PLAYWRIGHT_PATH||'playwright')
const bundle=await build({stdin:{loader:'tsx',resolveDir:process.cwd(),contents:
 "import {createRoot} from 'react-dom/client';import {PortalAmount} from './src/developer/PortalAmount';import Payments from './src/developer/PaymentListPanel';import Account from './src/developer/AccountHome';createRoot(document.querySelector('main')).render(<><Payments projectId='demo'/><section id='values'>{[['USD','0'],['NGN','1250000.5'],['USDT','0.000001'],['USDC','1000000000000000.123456'],['EURC','20'],['USDC','-2.00']].map(([currency,amount])=><div key={amount}><PortalAmount currency={currency} amount={amount}/></div>)}</section><Account apps={[{id:'demo',name:'Merchant',keys:[]}]} greeting='Hello'/></>)"},bundle:true,write:false,jsx:'automatic',plugins:[{name:'auth',setup(b){
 b.onResolve({filter:/^@privy-io\/react-auth$/},()=>({path:'session',namespace:'test'}))
 b.onLoad({filter:/.*/,namespace:'test'},()=>({contents:"export const usePrivy=()=>({user:{id:'demo'},getAccessToken:async()=>'fixture'})"}))
}}]})
const css=await checkoutTestCss()+'\n'+readFileSync('src/developer/developer.css','utf8')+[400,500,600,700].map(w=>"@font-face{font-family:'Plus Jakarta Sans';font-weight:"+w+";src:url(data:font/woff2;base64,"+readFileSync(require.resolve('@fontsource/plus-jakarta-sans/files/plus-jakarta-sans-latin-'+w+'-normal.woff2')).toString('base64')+")}").join('')
const browser=await chromium.launch({channel:'chrome',headless:true})
mkdirSync('output/playwright',{recursive:true})
try{
 for(const width of [320,390,1280])for(const theme of ['dark','light']){
 const page=await browser.newPage({viewport:{width,height:850}})
 page.setDefaultTimeout(5500)
 const errors=[]
 page.on('pageerror',e=>{console.error(e.message);errors.push(e.message)})
 const payments=['USDC','USDT'].map((asset,i)=>({events:[],transactions:[],product:'checkout',projectId:'demo',appName:'Merchant',asset,amount:i?'0.000001':'1000000',network:'base',status:'paid',createdAt:'2026-12-27T11:00:00Z',recordId:'record_'+i}))
 await page.route('**/*',r=>{
 const path=new URL(r.request().url()).pathname
 if(path.startsWith('/brand/'))return r.fulfill({path:'public'+path})
 if(path.startsWith('/api/'))return r.fulfill({json:{ok:true,payments,nextCursor:null,coverage:''}})
 return r.fulfill({contentType:'text/html',body:'<html class="'+theme+'"><meta name="viewport" content="width=device-width,initial-scale=1"><style>'+css+'</style><body class="developer-surface"><main class="portal-console p-4"></main></body></html>'})
 })
 await page.goto('https://portal.test/')
 await page.addScriptTag({content:bundle.outputFiles[0].text})
 await page.locator('summary.payment-line').first().waitFor().catch(async err=>{console.log((await page.locator('main').innerText()).slice(0,250));throw err})
 await page.locator('.account-payment .portal-amount').first().waitFor()
 await page.evaluate(()=>document.fonts.ready)
 await page.waitForFunction(()=>[...document.querySelectorAll('.portal-amount img:not([data-network])')].every(i=>i.naturalWidth))
 assert.deepEqual(await page.locator('#values .portal-amount-value').allTextContents(),['$0.00','\u20a61,250,000.50','0.000001','1,000,000,000,000,000.123456','20.00','-2.00'])
 assert.deepEqual(await page.locator('summary.payment-line .portal-amount').allInnerTexts(),['1,000,000.00','0.000001'])
 assert.equal(await page.locator('.account-payment-amount img:not([data-network])').count(),2)
 assert.equal(await page.locator('.account-payment-amount img[data-network]').count(),2)
 assert(await page.evaluate(()=>[...document.querySelectorAll('.portal-token-network img[data-network]')].every(img=>img.naturalWidth&&img.src.endsWith('/brand/base-round.png')&&getComputedStyle(img).filter==='none'&&img.width<img.previousElementSibling.width)))
 assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth),width)
 assert(await page.evaluate(()=>[...document.querySelectorAll('.portal-amount img:not([data-network])')].every(img=>img.width>0&&img.height>0&&getComputedStyle(img).filter==='none')))
 await page.screenshot({path:'output/playwright/portal-money-'+width+'-'+theme+'.png',fullPage:true})
 await page.locator('#values img').first().evaluate(img=>img.dispatchEvent(new Event('error')))
 await page.getByText('USDT',{exact:true}).first().waitFor()
 assert.equal(await page.locator('#values .portal-amount-code').first().textContent(),'USDT')
 assert.deepEqual(errors,[])
 await page.close()
 }
 console.log('PASS Portal payment list, activity, precision, fiat symbols and fallback at 320, 390 and 1280 in both themes')
}finally{await browser.close()}
