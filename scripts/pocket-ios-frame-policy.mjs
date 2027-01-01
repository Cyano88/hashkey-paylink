import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {join} from 'node:path'
const source=readFileSync('server.ts','utf8')
const start=source.indexOf("app.get('/pocket/identity-frame'")
const end=source.indexOf('\n})',start)
assert(start>0&&end>start)
for(const paused of [true,false]){
 let handle
 Function('app','process','join','__dirname',source.slice(start,end+3))(
  {get:(path,fn)=>{assert.equal(path,'/pocket/identity-frame');handle=fn}},
  {env:{NODE_ENV:'production',POCKET_KYC_ENROLLMENT_PAUSED:String(paused)}},join,process.cwd())
 for(const method of ['nin','government_id']){
  const headers={}
  const res={setHeader:(k,v)=>headers[k]=v,removeHeader:k=>delete headers[k],sendFile:path=>readFileSync(path,'utf8'),sendStatus:n=>n}
  assert.equal(handle({hostname:'other.example',query:{method}},res),404)
  const html=handle({hostname:'hashkey-paylink.onrender.com',query:{method}},res)
  const parents=headers['Content-Security-Policy'].match(/frame-ancestors ([^;]+)/)[1].split(' ')
  assert.deepEqual(parents,['capacitor://localhost','https://app.hashpaylink.com','https://pocket.hashpaylink.com','https://developer.hashpaylink.com','http://localhost:5173'])
  assert(html.includes("['capacitor://localhost','https://app.hashpaylink.com'"))
  assert.equal(headers['Cache-Control'],'no-store')
  assert(headers['Permissions-Policy'].startsWith(paused?'camera=()':'camera=(self)'))
 }
}
console.log('PASS exact iOS parent, HTTPS and local preview, both methods, paused and wrong-host cases')
