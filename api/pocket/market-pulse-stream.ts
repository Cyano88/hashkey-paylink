import WebSocket from 'ws'
import type {Response} from 'express'
import {pulseCoinId} from './market-pulse.js'

type Quote={asset:string,time:number,price:number,daily?:number}
type Listener=(q:Quote)=>void
const identifier=JSON.stringify({channel:'CGSimplePrice'})
const staleMs=45_000

// One socket for all open charts in this process. Only subscribe to coins in use.
export function createPulseFeed(connect:(key:string)=>WebSocket=key=>new WebSocket('wss://stream.coingecko.com/v1',{
  headers:{'x-cg-pro-api-key':key},handshakeTimeout:9000,maxPayload:65536,perMessageDeflate:false
})){
  const channels=new Map<string,{asset:string,listeners:Set<Listener>,latest?:Quote}>()
  let socket:WebSocket|undefined,ready=false,failures=0
  let retry:ReturnType<typeof setTimeout>|undefined,watchdog:ReturnType<typeof setTimeout>|undefined
  function send(body:object){
    if(socket?.readyState===WebSocket.OPEN)socket.send(JSON.stringify({identifier,...body}))
  }
  function tokens(ids:string[],action='set_tokens'){
    if(ready)send({command:'message',data:JSON.stringify({coin_id:ids,vs_currencies:['usd'],action})})
  }
  function arm(){
    clearTimeout(watchdog)
    watchdog=setTimeout(()=>socket?.terminate(),60_000)
  }
  function reconnect(){
    if(!channels.size||retry)return
    const delay=Math.min(60_000,2000*2**Math.min(5,failures++))
    retry=setTimeout(()=>{retry=undefined;open()},delay)
  }
  function open(){
    const key=process.env.COINGECKO_PRO_API_KEY?.trim()
    if(!key||socket||retry||!channels.size)return
    let ws:WebSocket
    try{ws=connect(key)}catch{reconnect();return}
    socket=ws
    arm()
    ws.on('open',()=>{if(socket===ws)send({command:'subscribe'})})
    ws.on('message',raw=>{
      if(socket!==ws)return
      let data
      try{data=JSON.parse(raw.toString())}catch{return}
      if(!data||typeof data!=='object')return
      if(data.type==='confirm_subscription'){
        ready=true
        tokens([...channels.keys()])
        return
      }
      if(data.type==='reject_subscription'||data.code>=4000){console.warn('pulse-provider rejected',Number(data.code)||0);ws.terminate();return}
      const tick=data.message?.c?data.message:data
      const channel=channels.get(tick.i)
      if(!ready||!channel||tick.c!=='C1'||(tick.vs!==undefined&&tick.vs!=='usd')||!Number.isFinite(tick.p)||tick.p<=0||!Number.isFinite(tick.t))return
      const time=Math.round(tick.t*1000),now=Date.now()
      if(time<now-staleMs||time>now+5000||time<=(channel.latest?.time??0))return
      const quote:Quote={asset:channel.asset,time,price:tick.p,...(Number.isFinite(tick.pp)?{daily:tick.pp}:{})}
      channel.latest=quote
      failures=0
      arm()
      for(const listener of channel.listeners)listener(quote)
    })
    ws.on('error',err=>{if(socket===ws){console.warn('pulse-provider connection',Number(err.message.match(/response: (\d{3})/)?.[1])||0);ws.terminate()}})
    ws.on('close',()=>{
      if(socket!==ws)return
      socket=undefined;ready=false
      clearTimeout(watchdog)
      reconnect()
    })
  }
  return (asset:string,listener:Listener)=>{
    const id=pulseCoinId(asset)
    if(!id)throw Error('Unsupported asset')
    let channel=channels.get(id)
    if(!channel){
      channel={asset,listeners:new Set()}
      channels.set(id,channel)
      tokens([id])
    }
    channel.listeners.add(listener)
    open()
    if(channel.latest&&Date.now()-channel.latest.time<staleMs)listener(channel.latest)
    return ()=>{
      if(!channel.listeners.delete(listener)||channel.listeners.size)return
      channels.delete(id)
      if(channels.size){tokens([id],'unset_tokens');return}
      clearTimeout(watchdog);clearTimeout(retry);retry=undefined
      const previous=socket
      ready=false;socket=undefined;failures=0
      previous?.close()
    }
  }
}
const subscribe=createPulseFeed()
const viewers=new Map<string,number>()
const snapshots=new Map<string,{until:number;task:Promise<Quote|null>}>()
function snapshot(asset:string){
  const cached=snapshots.get(asset)
  if(cached&&cached.until>Date.now())return cached.task
  const id=pulseCoinId(asset)!
  const task=(async()=>{
    const url='https://pro-api.coingecko.com/api/v3/simple/price?vs_currencies=usd&include_last_updated_at=true&include_24hr_change=true&ids='+id
    const response=await fetch(url,{headers:{'x-cg-pro-api-key':process.env.COINGECKO_PRO_API_KEY!.trim()},redirect:'error',signal:AbortSignal.timeout(3500)})
    if(!response.ok)return null
    const row=(await response.json())?.[id]
    const time=row?.last_updated_at*1000,price=row?.usd
    if(!Number.isSafeInteger(time)||time<Date.now()-staleMs||time>Date.now()+5000||!Number.isFinite(price)||price<=0)return null
    return {asset,time,price,source:'snapshot',...(Number.isFinite(row.usd_24h_change)?{daily:row.usd_24h_change}:{})}
  })().catch(()=>null)
  snapshots.set(asset,{until:Date.now()+30000,task})
  return task
}
// Native HTTP delivers complete JSON only. Wait for one newer quote, then let
// the client resume from its timestamp. Briefly keep the subscription between reads.
export function nextPulse(asset:unknown,after:unknown,owner:string,res:Response,listen=subscribe){
  if(typeof asset!=='string'||!pulseCoinId(asset)||typeof after!=='string'||!/^\d{1,13}$/.test(after))return res.sendStatus(400)
  if(!process.env.COINGECKO_PRO_API_KEY?.trim())return res.sendStatus(503)
  if(res.destroyed)return
  const count=viewers.get(owner)??0
  if(count>=4||viewers.size>=2000)return res.sendStatus(429)
  viewers.set(owner,count+1)
  let finished=false
  let off=()=>{}
  function cleanup(){
    if(finished)return
    finished=true
    clearTimeout(limit)
    const n=(viewers.get(owner)??1)-1
    if(n>0)viewers.set(owner,n)
    else viewers.delete(owner)
    setTimeout(()=>off(),6000).unref()
  }
  function finish(quote:Quote|null){
    if(finished)return
    cleanup()
    if(!res.destroyed)res.json({quote})
  }
  const limit=setTimeout(async()=>{
    const fallback=await snapshot(asset)
    finish(fallback&&fallback.time>Number(after)?fallback:null)
  },18000)
  res.once('close',cleanup)
  off=listen(asset,q=>{if(q.time>Number(after))finish(q)})
}
