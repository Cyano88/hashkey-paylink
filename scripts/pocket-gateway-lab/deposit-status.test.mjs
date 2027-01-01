import test from 'node:test'
import assert from 'node:assert/strict'
import ts from 'typescript'
import {readFileSync} from 'node:fs'
const src=readFileSync(new URL('../../api/circle-solana-email.ts',import.meta.url),'utf8')
const start=src.indexOf('export async function readCircleEvmChallenge(')
const code=ts.transpile(src.slice(start,src.indexOf('\n}',start)+2),{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS})
for(const mode of ['deposit','wrong wallet','other service'])test('Circle status lookup '+mode,async()=>{
 const api={},paths=[]
 let unlock
 const held=new Promise(resolve=>{unlock=resolve})
 const request=async path=>{
  paths.push(path)
  if(path.includes('challenges'))return {challenge:{correlationIds:['tx']}}
  return {transaction:{walletId:'owned',blockchain:'BASE',txHash:'txhash'}}
 }
 new Function('exports','circleApiKey','readCircleUserWallet','requireCircleGasStationEvmWallet','circleJson','EVM_CHAINS',code)(
  api,()=>'',()=>held,({wallets})=>{if(wallets[0]?.id!=='owned')throw Error('wrong wallet')},request,{base:{blockchain:'BASE'}})
 const result=api.readCircleEvmChallenge({walletId:'owned',chain:'base',challengeId:'stored',userToken:'test',depositCheck:mode!=='other service'})
 await Promise.resolve()
 assert.equal(paths.length,mode==='other service'?0:1)
 unlock({id:mode==='wrong wallet'?'other':'owned'})
 if(mode==='wrong wallet'){
  await assert.rejects(result,/wrong wallet/)
  assert.equal(paths.length,1)
 }else{
  assert.equal((await result).txHash,'txhash')
  assert.equal(paths.length,2)
 }
})
