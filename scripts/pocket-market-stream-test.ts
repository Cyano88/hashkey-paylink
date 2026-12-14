import assert from 'node:assert/strict'
import {EventEmitter} from 'node:events'
import {createPulseFeed} from '../api/pocket/market-pulse-stream.js'
import type WebSocket from 'ws'
class Socket extends EventEmitter{
  readyState=1
  sent:any[]=[]
  send(str:string){this.sent.push(JSON.parse(str))}
  receive(data:object){this.emit('message',Buffer.from(JSON.stringify(data)))}
  close(){this.readyState=3;this.emit('close')}
  terminate(){this.close()}
}
process.env.COINGECKO_PRO_API_KEY='fixture'
const sockets:Socket[]=[]
const subscribe=createPulseFeed(()=>{const s=new Socket();sockets.push(s);return s as unknown as WebSocket})
assert.throws(()=>subscribe('bad',()=>{}))
const seen:string[]=[]
const off=Array.from({length:20},()=>subscribe('BTC',q=>seen.push(q.asset)))
assert.equal(sockets.length,1)
const s=sockets[0]
s.emit('open')
assert.equal(s.sent[0].command,'subscribe')
s.receive({type:'confirm_subscription',identifier:s.sent[0].identifier})
assert.deepEqual(JSON.parse(s.sent[1].data).coin_id,['bitcoin'])
const sol=subscribe('SOL',q=>seen.push(q.asset))
assert.deepEqual(JSON.parse(s.sent[2].data).coin_id,['solana'])
const t=Date.now()/1000,frame={i:'bitcoin',p:100,t,c:'C1',vs:'usd',pp:2}
for(const patch of [{t:t-50},{p:0},{p:null},{i:'ripple'},{vs:'eur'},{t:t+90},{c:'C2'}])s.receive({...frame,...patch})
assert.equal(seen.length,0)
s.receive(frame);s.receive(frame);s.receive({...frame,t:t-3})
assert.equal(seen.length,20)
s.receive({...frame,i:'solana'})
assert.equal(seen[20],'SOL')
const late=subscribe('BTC',q=>seen.push(q.asset))
assert.equal(seen[21],'BTC')
late();off.forEach(fn=>fn())
assert.equal(JSON.parse(s.sent[3].data).action,'unset_tokens')
assert.equal(s.readyState,1)
s.close()
await new Promise(resolve=>setTimeout(resolve,2200))
assert.equal(sockets.length,2)
sol();sol()
assert.equal(sockets[1].readyState,3)
console.log('PASS shared subscriptions, validation, fanout, cache, reconnect, unsubscribe and idle shutdown')
