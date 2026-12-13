import assert from 'node:assert/strict'
import { build } from 'esbuild'
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright')
const stubs = {
 circleEvmEmailWallet: `export const resumeCircleEvmEmailWithdraw=(...args)=>reconcileCircleEvmEmailWithdraw(...args);export const readCirclePaymentFeeQuote=async()=>{}; export const reconcileCircleEvmEmailWithdraw=async()=>({state:'pending'});`,
 circleSolanaEmailWallet: `export const reconcileCircleSolanaTransfer=async()=>({state:'pending'}); export const sendCircleSolanaTransfer=async()=>{};`,
 solanaPaymentFees: `export const readSolanaRelayStatus=async()=>false;export const readSolanaPaymentQuote=async(walletAddress,recipient)=>({token:'fixture',quote:{walletAddress,recipient,chain:'solana',purpose:'wallet-send',amountUnits:'1000000',platformFeeUnits:'0',networkFeeUnits:'10',totalUnits:'1000010',expiresAt:Date.now()+90000}});export const sendQuotedSolanaPayment=async input=>{
   window.submissions++
   if(window.afterRelay)input.onChallenge({challengeId:'relay:testhash',transactionId:'relay:testhash'})
   throw Error('Network fees changed. Review the refreshed quote.')
 };`,
 pocketEvmTransferStatusClient: `export const recoverPocketEvmTransfer=async()=>({status:'pending'});`,
 pocketEvmTransferClient: `export const executePocketEvmTransfer=async(input)=>{window.submissions++;if(window.rejectBeforeChallenge)throw Object.assign(new Error(window.rejectBeforeChallenge),{submissionRejected:window.rejectBeforeChallenge==='Rejected before approval'});input.onChallenge({challengeId:'test',transactionId:'test'});input.onAccepted({challengeId:'test',transactionId:'test'});return new Promise((resolve,reject)=>{window.confirm=()=>resolve({txHash:'0x123',status:'confirmed'});window.unresolved=()=>resolve({txHash:'0x123',status:'submitted'});window.fail=()=>reject(Object.assign(new Error('Reverted'),{terminalFailure:true}));});};`
}
const bundle=await build({stdin:{contents:`import React from 'react';import{createRoot}from'react-dom/client';import useSend from './src/pocket/controllers/usePocketWithdrawalController';import CTA from './src/pocket/components/PocketSlideAction';const noop=()=>{};const asyncNoop=async()=>{};const wallet={address:window.sol?'11111111111111111111111111111111':'0x1111111111111111111111111111111111111111'};const session=async()=>({chain:'base',wallet});window.submissions=0;function App(){const send=useSend({owner:'fixture@pocket.test',network:window.sol?'solana':'base',chargeFees:!!window.sol,networkLabel:'Base',wallet,balance:10,resetKey:'test',restoreOperations:false,ensureWallet:asyncNoop,getEvmSession:session,getSolanaSession:asyncNoop,getAccessToken:async()=> 'test',refreshBalances:asyncNoop,clearExternalError:noop,onActivity:noop});window.send=send;return <><output>{send.status}:{send.error}</output><CTA plain approvalRequired={false} onPrepare={asyncNoop} status={send.status} onConfirm={()=>void send.withdraw({preserveForm:true})} labels={{idle:'Send',pending:'Confirming send'}}/></>};createRoot(document.getElementById('app')).render(<App/>);`,loader:'tsx',resolveDir:process.cwd()},bundle:true,write:false,format:'iife',define:{'process.env.NODE_ENV':'"test"','import.meta.env':'{}'},plugins:[{name:'isolate',setup(b){b.onResolve({filter:/.*/},a=>{const key=a.path.split('/').pop();if(stubs[key])return{path:key,namespace:'stub'}});b.onLoad({filter:/.*/,namespace:'stub'},a=>({contents:stubs[a.path],loader:'tsx',resolveDir:process.cwd()}))}}]})
const browser=await chromium.launch({headless:true,channel:'chrome'})
try {
 for(const outcome of ['confirm','unresolved','fail','lateFailure','edit']) {
 const page=await browser.newPage();await page.route('https://pocket.test/**',r=>r.fulfill({contentType:'text/html',body:'<div id="app"></div>'}));await page.goto('https://pocket.test/');await page.addScriptTag({content:bundle.outputFiles[0].text});await page.waitForFunction(()=>window.send);await page.evaluate(()=>{window.send.setAddress('0x2222222222222222222222222222222222222222');window.send.setAmount('1')});await page.getByRole('button',{name:'Send',exact:true}).click();await page.waitForFunction(()=>window.confirm);
 assert.equal(await page.locator('output').textContent(),'pending:','Acceptance must remain in active confirmation');assert.equal(await page.locator('button .animate-spin').count(),1,'Plain CTA retains real-work spinner');assert.equal(await page.getByRole('button').isDisabled(),true);
 await page.evaluate(outcome=>{if(outcome==='lateFailure'){const key=Object.keys(localStorage).find(k=>k.startsWith('pocket:send-attempt:'));const record=JSON.parse(localStorage[key]);localStorage[key]=JSON.stringify({...record,state:'confirmed',txHash:'0x123'});window.dispatchEvent(new Event('pocket:sends-updated'));window.fail()}else window[outcome==='edit'?'unresolved':outcome]()},outcome);await page.waitForFunction(()=>!window.send.pending);
 assert.equal(await page.locator('output').textContent(),(outcome==='confirm'||outcome==='lateFailure')?'successful:':(outcome==='unresolved'||outcome==='edit')?'submitted:':'idle:Reverted');assert.equal(await page.evaluate(()=>window.submissions),1);
 assert.deepEqual(await page.evaluate(()=>Object.keys(localStorage).filter(k=>k.startsWith('pocket:send-attempt:')).map(k=>JSON.parse(localStorage[k]).state)),[(outcome==='confirm'||outcome==='lateFailure')?'confirmed':(outcome==='unresolved'||outcome==='edit')?'submitted':'failed']);if(outcome==='edit'){await page.evaluate(()=>window.send.setAmount('2'));await page.waitForFunction(()=>window.send.amount==='2');await page.evaluate(()=>{const key=Object.keys(localStorage).find(k=>k.startsWith('pocket:send-attempt:'));localStorage[key]=JSON.stringify({...JSON.parse(localStorage[key]),state:'confirmed'});window.dispatchEvent(new Event('pocket:sends-updated'))});assert.equal(await page.locator('output').textContent(),'idle:','Old confirmation must not take over an edited form')}await page.close();
 }
 for (const rejection of ['Rejected before approval','Network response lost']) {
 const page=await browser.newPage();await page.route('https://pocket.test/**',r=>r.fulfill({contentType:'text/html',body:'<div id="app"></div>'}));await page.goto('https://pocket.test/');await page.addScriptTag({content:bundle.outputFiles[0].text});await page.waitForFunction(()=>window.send);
 await page.evaluate(rejection=>{window.rejectBeforeChallenge=rejection;window.send.setAddress('0x2222222222222222222222222222222222222222');window.send.setAmount('1')},rejection);
 await page.getByRole('button',{name:'Send',exact:true}).click();await page.waitForFunction(()=>window.submissions===1&&!window.send.pending);
 assert.equal(await page.locator('output').textContent(),rejection==='Rejected before approval'?'idle:Rejected before approval':'submitted:');
 assert.deepEqual(await page.evaluate(()=>Object.keys(localStorage).filter(k=>k.startsWith('pocket:send-attempt:')).map(k=>{const r=JSON.parse(localStorage[k]);return {state:r.state,challenge:!!r.challengeId,hash:!!r.txHash}})),[{state:rejection==='Rejected before approval'?'failed':'preparing',challenge:false,hash:false}]);
 await page.close();
 }
 for(const afterRelay of [false,true]){
  const page=await browser.newPage()
  page.setDefaultTimeout(5000)
  await page.route('https://pocket.test/**',r=>r.fulfill({contentType:'text/html',body:'<div id="app"></div>'}))
  await page.goto('https://pocket.test/')
  await page.evaluate(flag=>{window.sol=true;window.afterRelay=flag},afterRelay)
  await page.addScriptTag({content:bundle.outputFiles[0].text})
  await page.waitForFunction(()=>window.send)
  await page.evaluate(()=>{window.send.setAddress('So11111111111111111111111111111111111111112');window.send.setAmount('1')})
  await page.waitForFunction(()=>window.send.amount==='1')
  await page.evaluate(()=>window.send.prepare().catch(e=>e.message))
  await page.waitForFunction(()=>window.send.feePreview)
  await page.evaluate(()=>window.send.withdraw())
  const attempt=await page.evaluate(()=>JSON.parse(localStorage[Object.keys(localStorage).find(k=>k.startsWith('pocket:send-attempt:'))]))
  assert.equal(attempt.state,afterRelay?'submitted':'failed')
  if(afterRelay){
    const reason=await page.evaluate(()=>window.send.prepare().catch(e=>e.message))
    assert.match(reason,/already being checked/)
    await page.waitForFunction(()=>window.send.blockedReference)
    assert.equal(await page.evaluate(()=>window.send.blockedReference),'send:'+attempt.idempotencyKey)
    await page.evaluate(()=>window.send.withdraw())
    assert.equal(await page.evaluate(()=>window.submissions),1)
  }else assert.match(attempt.error,/Fees changed/)
  await page.close()
 }
 console.log('PASS quoted Solana errors before signing vs after relay reference, repeat blocked')
 console.log('PASS acceptance keeps active confirmation; verified success and terminal failure stop immediately; unresolved result retains journal; plain CTA spinner; one submission. Synthetic only.')
} finally {await browser.close()}
