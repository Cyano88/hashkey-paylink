import {getAddress,keccak256,parseAbi,zeroAddress,type Address,type Hex,type PublicClient} from 'viem'
import {privateKeyToAccount} from 'viem/accounts'
import type {ArcDependencies} from './arc-routes.js'

export type ArcManifest={escrow:Address;handler:Address;treasury:Address;authority:Address;escrowHash:Hex;handlerHash:Hex}
type Reader=Pick<PublicClient,'getChainId'|'getBlock'|'getCode'|'readContract'>
const abi=parseAbi([
 'function claimAuthority() view returns(address)','function handler() view returns(address)',
 'function treasury() view returns(address)','function escrow() view returns(address)',
 'function USDC() view returns(address)','function EXECUTOR() view returns(address)',
 'function gifts(bytes32) view returns(address sender,(bytes32 salt,address bearer,address recipient,uint128 amount,uint32 count,uint64 unlock,uint64 expiry) plan,uint32 remaining)',
 'function claimedAccount(bytes32,bytes32) view returns(bool)',
 'function claimedWallet(bytes32,address) view returns(bool)'
])
const invalid=():never=>{throw Error('Arc gift configuration mismatch')}
function loadAccount(value:string|undefined){
 if(!value||!/^(0x)?[0-9a-fA-F]{64}$/.test(value))return invalid()
 try{return privateKeyToAccount(('0x'+value.replace(/^0x/,'')) as Hex)}catch{return invalid()}
}

// Only called at registration. No per-request deployment lookups or fallback to another rail.
export async function bindArcAuthority(client:Reader,manifest:ArcManifest,env:NodeJS.ProcessEnv=process.env):Promise<Pick<ArcDependencies,'authority'|'chain'|'sign'>>{
 const account=loadAccount(env.POCKET_ARC_GIFT_AUTHORITY_KEY)
 const identityKey=env.POCKET_ARC_GIFT_IDENTITY_KEY
 if(!identityKey||!/^([a-f0-9]{64})$/i.test(identityKey)||/^0+$/.test(identityKey)||
   identityKey.toLowerCase()===env.POCKET_ARC_GIFT_AUTHORITY_KEY?.replace(/^0x/,'').toLowerCase())return invalid()
 const {handler,escrow,authority,treasury}=manifest
 const addresses=[handler,escrow,authority,treasury]
 if(addresses.some(a=>getAddress(a)!==a||a===zeroAddress)||new Set(addresses).size!==4||account.address!==authority)return invalid()
 if(await client.getChainId()!==5042)return invalid()
 const {number:blockNumber,hash}=await client.getBlock({blockTag:'finalized'})
 if(!hash||blockNumber==null)return invalid()
 const [h,v]=await Promise.all([handler,escrow].map(address=>client.getCode({address,blockNumber})))
 if(!h||!v||h==='0x'||v==='0x'||keccak256(h)!==manifest.handlerHash||keccak256(v)!==manifest.escrowHash)return invalid()
 const read=(address:Address,functionName:'claimAuthority'|'treasury'|'handler'|'escrow'|'USDC'|'EXECUTOR')=>
  client.readContract({address,abi,functionName,blockNumber})
 const fields=await Promise.all([read(escrow,'claimAuthority'),read(escrow,'treasury'),read(escrow,'handler'),
  read(handler,'escrow'),read(escrow,'USDC'),read(handler,'EXECUTOR')])
 const expected=[authority,treasury,handler,escrow,'0x3600000000000000000000000000000000000000','0xFa7be2f04F3Ad4ca969260729c6d45B5625984A7']
 if(fields.some((value,i)=>value!==expected[i]))return invalid()
 return {
  authority,
  async sign({domain,message}){
   if(domain.chainId!==5042||domain.verifyingContract!==escrow||domain.name!=='PocketCashGifts'||domain.version!=='1')return invalid()
   return account.signTypedData({domain,primaryType:'Claim',types:{Claim:[
    {name:'giftId',type:'bytes32'},{name:'accountId',type:'bytes32'},{name:'recipient',type:'address'},{name:'deadline',type:'uint64'}
   ]},message:{...message,deadline:BigInt(message.deadline)}})
  },
  async chain(){
   const block=await client.getBlock({blockTag:'finalized'})
   if(!block.hash||block.number==null)return invalid()
   const base={address:escrow,abi,blockNumber:block.number}
   return {chainId:5042n,escrow,now:Number(block.timestamp),identityKey,
    async gift(id){
     const [sender,plan,remaining]=await client.readContract({...base,functionName:'gifts',args:[id]})
     return {sender,plan:{...plan,count:BigInt(plan.count)},remaining:BigInt(remaining)}
    },
    async used(id,owner,wallet){
     const [a,b]=await Promise.all([client.readContract({...base,functionName:'claimedAccount',args:[id,owner]}),
       client.readContract({...base,functionName:'claimedWallet',args:[id,wallet]})])
     return a||b
    }}
  }
 }
}
