import assert from 'node:assert/strict'
const {chromium}=await import(process.env.PLAYWRIGHT_MODULE || 'file:///C:/Users/USER/AppData/Local/npm-cache/_npx/31e32ef8478fbf80/node_modules/playwright/index.mjs')
const browser=await chromium.launch({channel:'chrome',headless:true})
try {
  for (const query of ['environment=live&section=apps','environment=sandbox','terms','environment=live&section=apps&logoutFailure']) {
    console.log('Testing',query)
    const page=await browser.newPage({viewport:{width:query==='terms'?390:1440,height:850}})
    page.setDefaultTimeout(10000)
    await page.goto('http://127.0.0.1:4319/?'+query)
    await page.evaluate(()=>{window.__logoutHook=()=>new Promise((resolve,reject)=>{
      window.releaseLogout=resolve
      if(location.search.includes('logoutFailure'))reject(Error('fixture'))
    })})
    await page.getByRole('button',{name:'Sign out',exact:true}).first().click()
    const dialog=page.locator('dialog.developer-signout[open]')
    if(query.includes('logoutFailure')) {
      await dialog.getByRole('alert').waitFor()
      assert.match(await dialog.innerText(),/confirm sign-out/)
    } else {
      await dialog.getByText('Signing you out',{exact:false}).waitFor()
      assert.match(await dialog.evaluate(el=>getComputedStyle(el,'::backdrop').backdropFilter),/blur/)
      await page.keyboard.press('Escape')
      assert.ok(await dialog.isVisible())
      await page.evaluate(()=>window.releaseLogout())
      await page.locator('.developer-signin').waitFor()
      assert.ok(await dialog.isVisible())
      await dialog.waitFor({state:'detached'})
    }
    await page.close()
    console.log('PASS',query)
  }
} finally { await browser.close() }
