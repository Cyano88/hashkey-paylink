import {test} from 'node:test'
import assert from 'node:assert/strict'
import {endpoint,watch,state} from './pocket-watch.mjs'
const page={type:'page',url:'https://app.hashpaylink.com/',webSocketDebuggerUrl:'ws://localhost:123/devtools/page/ABC'}
test('only one Pocket page, and the socket is bound to the local forwarded port',()=>{
 assert.equal(endpoint([page],456),'ws://127.0.0.1:456/devtools/page/ABC')
 for(const pages of [[],[page,page],[{...page,url:'https://app.hashpaylink.com.invalid/'}],[{...page,webSocketDebuggerUrl:'ws://localhost/other'}]])
  assert.throws(()=>endpoint(pages,456))
})
test('a hidden screen is never read',()=>{
 global.document={hidden:true}
 try{assert.equal(state(),'hidden')}finally{delete global.document}
})
test('separate the approval prompt, verification and processing without reading PINs',()=>{
 let busy=false
 const dialog={getClientRects:()=>[1],querySelector(selector){
  assert.equal(selector,'button[aria-busy="true"]')
  return busy?{}:null
 }}
 global.document={querySelector:selector=>{
  assert.equal(selector,'[role="dialog"][aria-label="Enter Pocket PIN"]')
  return dialog
 }}
 try{
  assert.equal(state(),'approval prompt')
  busy=true
  assert.equal(state(),'verifying')
  global.document.querySelector=()=>null
  global.document.querySelectorAll=selector=>selector==='iframe'?[]:[
   {getClientRects:()=>[1],matches:()=>false,innerText:'Processing',disabled:true}]
  assert.equal(state(),'processing (disabled)')
 }finally{delete global.document}
})
test('time the visible bank lookup indicator without reading recipient data',()=>{
 global.document={querySelector:selector=>selector.includes('Looking up account name')?{getClientRects:()=>[1]}:null}
 try{assert.equal(state(),'bank lookup')}finally{delete global.document}
})
test('reuse one socket, accept only fixed labels, log transitions without repeated states',async()=>{
 const states=['continue','continue','confirm payment'],out=[]
 const ws={send(command){
  const {method,id,params}=JSON.parse(command)
  assert.equal(method,'Runtime.evaluate')
  assert.equal(params.expression,'('+state.toString()+')()')
  this.onmessage({data:JSON.stringify({id,result:{result:{value:states[id-1]}}})})
 }}
 const report=await watch(ws,3,0,x=>out.push(x.state))
 assert.equal(report.samples,3)
 assert.deepEqual(out,['continue','confirm payment'])
 states[0]='private text'
 await assert.rejects(watch(ws,1,0,()=>assert.fail()),/disconnected/)
})
