import type {CircleEvmEmailSession} from './circleEvmEmailWallet'
import type {ArcTradeSessionOwner} from './arcTradeSessionPersistence'
export type CheckoutSessionChain='base'|'arbitrum'|'arc'|'ethereum'|'polygon'
type Wallet=CircleEvmEmailSession['wallet']
type StorageLike=Pick<Storage,'getItem'|'setItem'|'removeItem'|'key'|'length'>
const prefix=(owner:ArcTradeSessionOwner)=>'pocket:checkout-session:v1:'+encodeURIComponent(owner.walletAppId)+':'+encodeURIComponent(owner.userId)+':'
const invalid=(e:unknown)=>/HTTP (401|403)|(?:refresh|user|session) token.{0,60}(?:invalid|expired|revoked|already used)|(?:invalid|expired|revoked).{0,60}(?:refresh|user|session) token|unauthori[sz]ed|did not return a refreshed wallet session/i.test(String((e as Error)?.message||e))
const matches=(a:Wallet,b:Wallet)=>a.id===b.id&&a.address.toLowerCase()===b.address.toLowerCase()&&a.blockchain===b.blockchain
export function createCheckoutSessionPersistence(deps:{storage:()=>StorageLike;flush?:()=>Promise<void>;identity:(chain:CheckoutSessionChain)=>Promise<{appId:string;deviceId:string|null}>;refresh:(s:CircleEvmEmailSession)=>Promise<CircleEvmEmailSession>;resolve:(s:CircleEvmEmailSession,token:string,chain:CheckoutSessionChain,wallet:Wallet,active:()=>boolean)=>Promise<CircleEvmEmailSession>}){
 const locks=new Map<string,Promise<unknown>>()
 const read=(key:string)=>{try{return deps.storage().getItem(key)}catch{return null}}
 const remove=(key:string)=>{try{deps.storage().removeItem(key)}catch{}}
 const save=(owner:ArcTradeSessionOwner,s:CircleEvmEmailSession)=>{
  if(!owner.userId||!owner.email||!owner.walletAppId||!s.appId||!s.deviceId||!s.refreshToken||!s.wallet?.id)return
  // Same renewal model as PayStream: no SDK encryption key is persisted.
  const session={chain:s.chain,appId:s.appId,deviceId:s.deviceId,userToken:s.userToken,refreshToken:s.refreshToken,wallet:s.wallet}
  try{deps.storage().setItem(prefix(owner)+s.appId,JSON.stringify({version:1,owner,session}))}catch{}
 }
 const saveIfCurrent=(owner:ArcTradeSessionOwner,s:CircleEvmEmailSession)=>{
  const raw=read(prefix(owner)+s.appId)
  if(!raw)return
  let saved
  try{saved=JSON.parse(raw)}catch{return}
  if(saved.owner?.email?.toLowerCase()===owner.email.toLowerCase()&&saved.session?.deviceId===s.deviceId&&saved.session.refreshToken===s.refreshToken)save(owner,s)
 }
 const clear=(owner:ArcTradeSessionOwner)=>{try{const storage=deps.storage();for(let i=storage.length-1;i>=0;i--){const key=storage.key(i);if(key?.startsWith(prefix(owner)))storage.removeItem(key)}}catch{}}
 const restore=async(owner:ArcTradeSessionOwner,token:string,chain:CheckoutSessionChain,wallet:Wallet|undefined,active:()=>boolean)=>{
  if(!token||!active())return undefined
  const identity=await deps.identity(chain),key=prefix(owner)+identity.appId
  const run=async()=>{
   const raw=read(key);if(!raw||!active())return undefined
   let saved;try{saved=JSON.parse(raw)}catch{remove(key);return undefined}
   const s=saved?.session
   if(saved?.version!==1||saved.owner?.userId!==owner.userId||saved.owner?.walletAppId!==owner.walletAppId||saved.owner?.email?.toLowerCase()!==owner.email.toLowerCase()||s?.appId!==identity.appId||s?.deviceId!==identity.deviceId||!s?.refreshToken||!s?.userToken||!s?.wallet?.id||!s?.wallet?.address||!s?.wallet?.blockchain||!['base','arbitrum','arc','ethereum','polygon'].includes(s.chain)){remove(key);return undefined}
   const expectedWallet=wallet??s.wallet
   let renewed:CircleEvmEmailSession
   try{renewed=await deps.refresh({...s,encryptionKey:''})}catch(e){if(invalid(e)&&read(key)===raw){remove(key);return undefined}throw e}
   if(!renewed.encryptionKey||!renewed.refreshToken||renewed.appId!==s.appId||renewed.deviceId!==s.deviceId||!matches(renewed.wallet,s.wallet)){if(read(key)===raw)remove(key);return undefined}
   if(read(key)!==raw)return undefined
   save(owner,renewed)
   await deps.flush?.()
   const renewalRecord=read(key)
   if(!active())return undefined
   // A wallet-link request may have failed after OTP succeeded. In that case
   // the refreshed Circle session itself is the recovery input; the caller
   // will re-link it through the ownership-verifying Pocket endpoint. The
   // restoreCheckoutWallet endpoint requires an existing link, so calling it
   // here would make that partial-login state impossible to recover.
   const resolved=wallet?await deps.resolve(renewed,token,chain,expectedWallet,active):renewed
   if(!active()||read(key)!==renewalRecord)return undefined
   if(resolved.chain!==chain||resolved.appId!==identity.appId||!matches(resolved.wallet,expectedWallet)){if(read(key)===renewalRecord)remove(key);return undefined}
   save(owner,resolved)
   return resolved
  }
  const previous=locks.get(key)||Promise.resolve(),pending=previous.catch(()=>undefined).then(run)
  locks.set(key,pending);try{return await pending}finally{if(locks.get(key)===pending)locks.delete(key)}
 }
 return{save,saveIfCurrent,restore,clear}
}
const sessions=createCheckoutSessionPersistence({
 storage:()=>window.sessionStorage,
 identity:async chain=>(await import('./circleEvmEmailWallet')).circleEvmEmailSessionIdentity(chain),
 refresh:async s=>(await import('./circleEvmEmailWallet')).refreshCircleEvmEmailSession(s),
 resolve:async(s,token,chain)=>{
  const {restoreBrowserCheckoutWallet}=await import('./circleEvmEmailWallet')
  const restored=await restoreBrowserCheckoutWallet(s,token,chain)
  return restored
 }
})
export const saveCheckoutCircleSession=sessions.save
export const updateCheckoutCircleSession=sessions.saveIfCurrent
export const restoreCheckoutCircleSession=sessions.restore
export const clearCheckoutCircleSession=sessions.clear
