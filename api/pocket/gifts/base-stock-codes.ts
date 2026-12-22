import {formatUnits} from 'viem'
import {createHmac,randomBytes} from 'node:crypto'
import {getAddress,Interface,verifyTypedData,ZeroAddress} from 'ethers'
import type {GiftCodeStore} from './codes.js'
import {GiftError} from './types.js'
import {GIFT_CODE_ALPHABET} from '../../../src/pocket/features/gifts/giftCode.js'

type FundedPool={
 asset?:string;units?:bigint
 owner:string; sender:string; recipientId?:string; senderHandle?:string; recipient:string; beneficiary?:string
 unlockAt:number; expiry:number; remaining:number; symbol:string; quantity:string; message?:string
}
const claimAbi=new Interface(['function claim(bytes32,bytes32,uint64,bytes)'])
const types={Claim:[
 {name:'giftId',type:'bytes32'},{name:'account',type:'bytes32'},
 {name:'recipient',type:'address'},{name:'deadline',type:'uint64'}
]}
type Dependencies={
 store:GiftCodeStore; key:()=>Buffer; escrow:string; authority:string
 // Return only a finalized funding record matched to this deployment and its current pool.
 funded:(id:string)=>Promise<FundedPool|null>
 wallet:(owner:string)=>Promise<string>
 eligible:(owner:string,asset:string)=>Promise<boolean>
 claimed:(id:string,account:string,wallet:string,asset?:string)=>Promise<boolean|{claimed:boolean;ratio:bigint}>
 sign:(domain:{name:string;version:string;chainId:number;verifyingContract:string},schema:typeof types,
  value:{giftId:string;account:string;recipient:string;deadline:number})=>Promise<string>
 now?:()=>number
}
const unavailable=()=>new GiftError(404,'Gift unavailable.')
const path='https://pocket.hashpaylink.com/stocks/gift#'
const format=(c:string)=>c.match(/.{4}/g)!.join('-')
function parse(input:string){
 if(typeof input!=='string'||input.length>512)throw unavailable()
 const raw=input.trim()
 const code=(raw.startsWith(path)?raw.slice(path.length):raw).replace(/-/g,'').toUpperCase()
 if(code.length!==16||![...code].every(c=>GIFT_CODE_ALPHABET.includes(c)))throw unavailable()
 return code
}

export function stockCodes(d:Dependencies){
 const escrow=getAddress(d.escrow),authority=getAddress(d.authority)
 if(escrow===ZeroAddress||authority===ZeroAddress)throw Error('Missing stock code deployment')
 const scope='stock:8453:'+escrow+':'
 const time=()=>Math.floor((d.now??Date.now)()/1000)
 function digest(purpose:string,value:string){
  const key=d.key()
  if(key.length!==32)throw Error('Missing stock code key')
  return createHmac('sha256',key).update(scope+purpose+'\0'+value).digest('hex')
 }
 function derive(id:string,nonce:string){
  const bytes=Buffer.from(digest('code',id+':'+nonce),'hex')
  return Array.from(bytes.subarray(0,16),b=>GIFT_CODE_ALPHABET[b&31]).join('')
 }
 async function limit(owner:string,ip:string,kind:'issue'|'resolve'|'claim'){
  if(!owner||!ip)throw unavailable()
  const now=time()*1000
  for(const [label,n] of [['user:'+owner,kind==='resolve'?60:10],['ip:'+ip,kind==='resolve'?240:30],['global',1000]] as const){
   if(kind==='resolve'&&label==='global')continue
   await d.store.consume(digest(kind,label),n,label==='global'?3600000:900000,now)
  }
 }
 async function issue(owner:string,ip:string,id:string,verifiedBatch=false){
  if(!verifiedBatch)await limit(owner,ip,'issue')
  if(!/^0x[0-9a-f]{64}$/.test(id))throw unavailable()
  const pool=await d.funded(id)
  if(!pool||pool.owner!==owner||pool.expiry<=time()||pool.remaining<1)throw unavailable()
  const record=await d.store.allocate(scope+id,()=>{
   const nonce=randomBytes(16).toString('hex')
   return {giftId:scope+id,sealed:nonce,hash:digest('lookup',derive(id,nonce))}
  })
  const code=derive(id,record.sealed)
  if(record.giftId!==scope+id||record.hash!==digest('lookup',code))throw unavailable()
  return {code:format(code),link:path+format(code)}
 }
 async function lookup(owner:string,input:string){
  const code=parse(input)
  const record=await d.store.read(digest('lookup',code))
  if(!record?.giftId.startsWith(scope))throw unavailable()
  const id=record.giftId.slice(scope.length)
  if(derive(id,record.sealed)!==code)throw unavailable()
  const p=await d.funded(id)
  if(!p||p.owner===owner)throw unavailable()
  const wallet=getAddress(await d.wallet(owner))
  if(wallet===ZeroAddress||wallet===getAddress(p.sender))throw unavailable()
  const recipient=getAddress(p.recipient)
  if(recipient!==ZeroAddress&&(p.beneficiary!==owner||recipient!==wallet))throw unavailable()
  const account='0x'+digest('account',id+':'+owner)
  const observation=await d.claimed(id,account,wallet,p.asset)
  const claimed=typeof observation==='boolean'?observation:observation.claimed
  const now=time()
  const state=claimed?'claimed':now>=p.expiry?'expired':p.remaining===0?'exhausted':now<p.unlockAt?'locked':'ready'
  const visible=state==='ready'||state==='claimed'
  let quantity=p.quantity
  if(visible&&p.units!==undefined){
   if(typeof observation==='boolean'||observation.ratio<=0n)throw unavailable()
   const adjusted=p.units*observation.ratio/10n**18n
   if(adjusted<=0n)throw unavailable()
   quantity=formatUnits(adjusted,8)
  }
  return {id,account,wallet,p,view:{state,personal:!!p.beneficiary,sender:p.senderHandle,code:format(code),unlock:p.unlockAt,expiry:p.expiry,
    ...(visible?{symbol:p.symbol,quantity,message:p.message}:{})}}
 }
 async function resolve(owner:string,ip:string,input:string){
  await limit(owner,ip,'resolve')
  return (await lookup(owner,input)).view
 }
 async function personalOpen(owner:string,ip:string,input:string){
  await limit(owner,ip,'resolve')
  const {id,p,view}=await lookup(owner,input)
  if(view.state!=='ready'||p.beneficiary!==owner||!p.recipientId||getAddress(p.recipient)===ZeroAddress)throw unavailable()
  return {pool:id,sender:p.owner,recipientId:p.recipientId}
 }
 async function prepareClaim(owner:string,ip:string,input:string){
  await limit(owner,ip,'claim')
  const {id,account,wallet,p,view}=await lookup(owner,input)
  if(view.state!=='ready'||!await d.eligible(owner,p.symbol))throw unavailable()
  const domain={name:'PocketStockCodes',version:'1',chainId:8453,verifyingContract:escrow}
  const deadline=Math.min(time()+120,p.expiry)
  const value={giftId:id,account,recipient:wallet,deadline}
  const signature=await d.sign(domain,types,value)
  if(time()>=deadline||verifyTypedData(domain,types,value,signature)!==authority)throw unavailable()
  return {pool:id,community:!p.beneficiary,chainId:8453,from:wallet,to:escrow,value:0n,data:claimAbi.encodeFunctionData('claim',[id,account,deadline,signature])}
 }
 // Only called with pools read from the authenticated sender's plans.
 async function existing(ids:string[]){
  const found=new Map<string,{code:string;link:string}>()
  if(!d.store.issued)throw unavailable()
  const keys=new Set(ids.map(id=>scope+id))
  for(const record of await d.store.issued([...keys])){
   if(!keys.has(record.giftId))continue
   const id=record.giftId.slice(scope.length)
   const raw=derive(id,record.sealed)
   if(digest('lookup',raw)!==record.hash)throw unavailable()
   found.set(id,{code:format(raw),link:path+format(raw)})
  }
  return found
 }
 async function issueBatch(owner:string,ip:string,ids:string[]){
  await limit(owner,ip,'issue')
  const grants=[]
  for(const id of ids)grants.push(await issue(owner,ip,id,true))
  return grants
 }
 return {time,existing,issue,issueBatch,resolve,prepareClaim,personalOpen}
}
