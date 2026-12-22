import {createCipheriv,createDecipheriv,createHash,randomBytes} from 'node:crypto'
import {createWalletClient,getAddress,http,recoverTypedDataAddress,type Address} from 'viem'
import {polygon} from 'viem/chains'
import {readDurableJson,mutateDurableJson} from '../render-durable-store.js'

type Owner={id:string;walletId:string;address:Address}
type Cred={apiKey:string;secret:string;passphrase:string}
type RecordV1={sealed:string}|{attempt:string;until:number}
type Store={read:(key:string)=>Promise<RecordV1|undefined>;write:(key:string,update:(old:RecordV1|undefined)=>RecordV1)=>Promise<RecordV1>}
const store:Store={read:key=>readDurableJson<RecordV1>(key),write:(key,fn)=>mutateDurableJson<RecordV1>(key,fn)}
const host='https://clob.polymarket.com'
function valid(data:Cred){
 if(![data?.apiKey,data?.secret,data?.passphrase].every(v=>typeof v==='string'&&/^[!-~]{1,1024}$/.test(v)))throw Error()
 return {apiKey:data.apiKey,secret:data.secret,passphrase:data.passphrase}
}
function vault(w:Owner,key:string){
 if(!/^[a-f0-9]{64}$/.test(key)||!w.id||!w.walletId)throw Error()
 const binding=JSON.stringify(['pocket:polymarket:clob:137:v1',w.id,w.walletId,getAddress(w.address)])
 const aad=Buffer.from(binding)
 return {
  index:'pocket:polymarket:clob:v1:'+createHash('sha256').update(aad).digest('hex'),
  seal(data:Cred){
   const iv=randomBytes(12),cipher=createCipheriv('aes-256-gcm',Buffer.from(key,'hex'),iv)
   cipher.setAAD(aad)
   const bytes=Buffer.concat([cipher.update(JSON.stringify(valid(data))),cipher.final()])
   return {sealed:Buffer.concat([iv,cipher.getAuthTag(),bytes]).toString('base64')}
  },
  open(row:RecordV1){
   if(!('sealed' in row))throw Error()
   const bytes=Buffer.from(row.sealed,'base64')
   const decipher=createDecipheriv('aes-256-gcm',Buffer.from(key,'hex'),bytes.subarray(0,12))
   decipher.setAAD(aad)
   decipher.setAuthTag(bytes.subarray(12,28))
   return valid(JSON.parse(Buffer.concat([decipher.update(bytes.subarray(28)),decipher.final()]).toString()))
  }
 }
}

async function proofHeaders(address:Address,proof:unknown){
 const {timestamp,signature}=(proof??{}) as {timestamp:string;signature:`0x${string}`}
 if(typeof timestamp!=='string'||!/^\d{10}$/.test(timestamp)||Math.abs(Number(timestamp)-Date.now()/1000)>60||
   typeof signature!=='string'||!/^0x[0-9a-fA-F]{130}$/.test(signature))throw Error()
 const recovered=await recoverTypedDataAddress({
   domain:{name:'ClobAuthDomain',version:'1',chainId:137},primaryType:'ClobAuth',
   types:{ClobAuth:[{name:'address',type:'address'},{name:'timestamp',type:'string'},{name:'nonce',type:'uint256'},{name:'message',type:'string'}]},
   message:{address,timestamp,nonce:0n,message:'This message attests that I control the given wallet'},signature})
 if(recovered!==getAddress(address))throw Error()
 return {POLY_ADDRESS:address,POLY_SIGNATURE:signature,POLY_TIMESTAMP:timestamp,POLY_NONCE:'0'}
}

// No arbitrary paths or headers. The only write to the exchange is first-time key creation.
export async function marketLogin(w:Owner,proof?:unknown,db=store,request:typeof fetch=fetch,key=process.env.POCKET_POLYMARKET_CREDENTIAL_KEY_V1??''){
 try{
  const v=vault(w,key)
  const row=await db.read(v.index)
  if(row&&'sealed' in row){v.open(row);return 'saved'}
  if(proof===undefined)return 'needed'
  const headers=await proofHeaders(w.address,proof)
  // A short reservation serializes first activation without holding a DB connection during HTTP.
  const attempt=randomBytes(16).toString('hex')
  const claim=await db.write(v.index,old=>old&&('sealed' in old||old.until>Date.now())?old:{attempt,until:Date.now()+20000})
  if('sealed' in claim){v.open(claim);return 'saved'}
  if(claim.attempt!==attempt)return 'busy'
  const send=(path:string,h:Record<string,string>,method='GET')=>request(host+path,{
   method,headers:h,signal:AbortSignal.timeout(4500),redirect:'error',cache:'no-store',credentials:'omit'})
  let res=await send('/auth/derive-api-key',headers)
  if(res.status===400){
   const problem=await res.json()
   if(problem?.error!=='Could not derive api key!')return 'rejected'
   res=await send('/auth/api-key',headers,'POST')
  }
  if(!res.ok)return res.status===403?'denied':'rejected'
  const data=valid(await res.json())
  const {createL2Headers}=await import('@polymarket/clob-client-v2')
  const path='/auth/ban-status/closed-only'
  const signer=createWalletClient({account:w.address,chain:polygon,transport:http()})
  const signed=await createL2Headers(signer,{key:data.apiKey,secret:data.secret,passphrase:data.passphrase},{method:'GET',requestPath:path})
  const check=await send(path,Object.fromEntries(Object.entries(signed).map(([k,val])=>[k,String(val)])))
  if(!check.ok||typeof (await check.json())?.closed_only!=='boolean')return 'unconfirmed'
  const saved=await db.write(v.index,old=>{
   if(!old||!('attempt' in old)||old.attempt!==attempt)throw Error()
   return v.seal(data)
  })
  v.open(saved)
  return 'saved'
 }catch{return 'unavailable'}
}
