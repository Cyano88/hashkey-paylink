#!/usr/bin/env node
import {createHash} from 'node:crypto'
import {StdioServerTransport} from '@modelcontextprotocol/sdk/server/stdio.js'
import {sandboxTools,SandboxError} from './tools.mjs'
import {createDeveloperSandboxHandler,SANDBOX_ASSETS,SANDBOX_ENDPOINT} from './dist/simulation.mjs'

const flags=process.argv.slice(2)
if(flags.length>1||flags.length&&flags[0]!=='--portal')throw Error('Only --portal is supported.')
const portal=flags.length===1
const key=portal?process.env.HASHPAYLINK_TEST_KEY:undefined
if(portal&&!/^hpl_test_[a-f0-9]{64}_[a-f0-9]{64}$/.test(key||''))throw Error('Set HASHPAYLINK_TEST_KEY to a sandbox key.')
const stores=new Map()
const local=createDeveloperSandboxHandler(async()=>({userId:'local-agent'}),{
 read:async k=>structuredClone(stores.get(k)),
 mutate:async(k,update)=>{const next=update(structuredClone(stores.get(k)));stores.set(k,next);return next}
})
async function request(query,body,reference){
 const method=body?'POST':'GET'
 const headers=reference?{'idempotency-key':createHash('sha256').update('mcp:'+reference).digest('hex')}:{}
 if(!portal){
  const res={status(){return this},json(data){this.data=data}}
  await local({method,headers,query,body},res)
  if(!res.data.ok)throw new SandboxError(res.data.error)
  return res.data
 }
 const url=new URL(SANDBOX_ENDPOINT,'https://app.hashpaylink.com')
 for(const [name,value] of Object.entries(query))url.searchParams.set(name,value)
 const res=await fetch(url,{method,headers:{...headers,'x-api-key':key,'content-type':'application/json'},
  body:JSON.stringify(body),redirect:'error',signal:AbortSignal.timeout(12000),cache:'no-store'})
 if(!res.ok)throw new SandboxError(({401:'Check your sandbox key.',404:'Test checkout not found.',409:'Check the order reference and current payment status.',400:'Check the sandbox payment details.'})[res.status]||'Sandbox request failed.')
 const data=await res.json()
 if(!data.ok||data.environment!=='test'||data.simulated!==true)throw new SandboxError('Expected a sandbox response.')
 return data
}
await sandboxTools({request,SANDBOX_ASSETS,portal}).connect(new StdioServerTransport())
