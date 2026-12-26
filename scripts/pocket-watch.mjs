// Node 22+. Read only. No screenshots, page text, transaction IDs, PINs or CDP inputs.
import {execFileSync} from 'node:child_process'
import {join} from 'node:path'
import {pathToFileURL} from 'node:url'

const packageName='com.hashpaylink.pocket'
export function endpoint(list,port){
 const matches=list.filter(t=>t.type==='page'&&/^https:\/\/app\.hashpaylink\.com(?:\/|$)/.test(t.url))
 if(matches.length!==1)throw Error('Expected one Pocket WebView')
 const {pathname}=new URL(matches[0].webSocketDebuggerUrl)
 if(!/^\/devtools\/page\/[\w.-]+$/.test(pathname))throw Error('Unexpected page endpoint')
 return 'ws://127.0.0.1:'+port+pathname
}
export function state(){
 if(document.hidden)return 'hidden'
 // Only inspect the visibility and busy state of the PIN dialog. Never read input fields.
 const pin=document.querySelector('[role="dialog"][aria-label="Enter Pocket PIN"]')
 if(pin?.getClientRects().length)return pin.querySelector('button[aria-busy="true"]')?'verifying':'approval prompt'
 if(document.querySelector('[data-bank-entry]:not([hidden]) [role="status"][aria-label="Looking up account name"]')?.getClientRects().length)return 'bank lookup'
 const labels=[...document.querySelectorAll('button,h1,h2,[role="alert"]')].filter(x=>x.getClientRects().length)
 if(labels.some(x=>x.matches('[role="alert"]')))return 'alert'
 if([...document.querySelectorAll('iframe')].some(x=>x.getBoundingClientRect().height>100))return 'embedded screen'
 const text=labels.map(x=>x.innerText.trim().toLowerCase())
 for(const label of ['receipt','successful','view receipt','processing','confirming','confirm payment','continue','bank transfer','digital assets','home']){
  const i=text.indexOf(label)
  if(i!==-1)return label+(labels[i].disabled?' (disabled)':'')
 }
 return 'other'
}
export async function watch(ws,n,interval,output){
 let pending
 const fail=()=>pending?.reject(Error('Pocket WebView disconnected'))
 ws.onclose=ws.onerror=fail
 ws.onmessage=({data})=>{
  let msg
  try{msg=JSON.parse(data)}catch{return fail()}
  if(!pending||msg.id!==pending.id)return
  const value=msg.result?.result?.value
  if(typeof value!=='string'||!/^(hidden|alert|embedded screen|receipt|successful|view receipt|processing|bank lookup|approval prompt|verifying|confirming|confirm payment|continue|bank transfer|digital assets|home|other)( \(disabled\))?$/.test(value))return fail()
  pending.resolve(value)
 }
 const start=performance.now()
 let previous,elapsed=0
 for(let id=1;id<=n;id++){
  const t=performance.now()
  let timer
  const result=await new Promise((resolve,reject)=>{
   pending={id,resolve,reject}
   timer=setTimeout(fail,2500)
   const send=()=>ws.send(JSON.stringify({id,method:'Runtime.evaluate',params:{expression:'('+state.toString()+')()',returnByValue:true}}))
   if(id===1&&ws.readyState===0)ws.onopen=send
   else send()
  }).finally(()=>{clearTimeout(timer);pending=null})
  elapsed+=performance.now()-t
  if(previous!==result)output({ms:Math.round(performance.now()-start),state:result})
  previous=result
  if(id<n)await new Promise(resolve=>setTimeout(resolve,interval))
 }
 return {samples:n,readMs:Math.round(elapsed)}
}
async function main(){
 if(typeof WebSocket==='undefined')throw Error('Use Node 22 or newer for the local Pixel monitor')
 const n=Number(process.argv[2]??1),interval=Number(process.argv[3]??250)
 if(!Number.isInteger(n)||n<1||n>600||!Number.isInteger(interval)||interval<100||interval>2000||n*interval>180000)throw Error('Usage: node scripts/pocket-watch.mjs [samples 1-600] [interval-ms 100-2000], max 180 seconds')
 const sdk=process.env.ANDROID_HOME||process.env.ANDROID_SDK_ROOT||(process.env.LOCALAPPDATA&&join(process.env.LOCALAPPDATA,'Android','Sdk'))
 const binary=sdk?join(sdk,'platform-tools',process.platform==='win32'?'adb.exe':'adb'):'adb'
 const adb=(...args)=>execFileSync(binary,args,{windowsHide:true,timeout:5000,encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim()
 const pid=adb('shell','pidof',packageName)
 if(!/^\d+$/.test(pid))throw Error('Open your Pocket debug build first')
 const port=adb('forward','tcp:0','localabstract:webview_devtools_remote_'+pid)
 if(!/^\d+$/.test(port))throw Error('ADB forwarding failed')
 let ws
 const cleanup=()=>{try{ws?.close()}finally{adb('forward','--remove','tcp:'+port)}}
 const stop=()=>{try{cleanup()}finally{process.exit(130)}}
 process.once('SIGINT',stop);process.once('SIGTERM',stop)
 try{
  const list=await (await fetch('http://127.0.0.1:'+port+'/json/list',{signal:AbortSignal.timeout(3000),redirect:'error'})).json()
  ws=new WebSocket(endpoint(list,port))
  console.log(await watch(ws,n,interval,console.log))
 }finally{
  process.off('SIGINT',stop);process.off('SIGTERM',stop)
  cleanup()
 }
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)main().catch(e=>{
 console.error(e.cmd?'Check adb and ANDROID_SERIAL':e.message)
 process.exitCode=1
})
