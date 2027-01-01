import {createPublicClient,decodeAbiParameters,encodeAbiParameters,hashTypedData,http,isAddress,parseAbi,parseAbiParameters,zeroAddress,type Address,type Hex} from 'viem'
import {base} from 'viem/chains'

const permit2='0x000000000022d473030f116ddee9f6b43ac78ba3'
const registry='0x00000000000004533fe15556b1e086bb1a72ceae'
const types={
  PermitTransferFrom:[{name:'permitted',type:'TokenPermissions'},{name:'spender',type:'address'},{name:'nonce',type:'uint256'},{name:'deadline',type:'uint256'}],
  TokenPermissions:[{name:'token',type:'address'},{name:'amount',type:'uint256'}]
} as const
function check(value:unknown):asserts value{if(!value)throw Error('Invalid Base stock review')}
function obj(value:unknown):Record<string,unknown>{
  check(value&&typeof value==='object'&&!Array.isArray(value))
  return value as Record<string,unknown>
}
function address(value:unknown):Address{
  check(typeof value==='string'&&isAddress(value)&&value!==zeroAddress)
  return value.toLowerCase() as Address
}
function units(value:unknown){
  check(typeof value==='string'&&/^(0|[1-9]\d{0,77})$/.test(value)&&BigInt(value)<2n**256n)
  return BigInt(value)
}
const executeArgs=parseAbiParameters('address,address,uint256,bytes[],bytes32')
function decodeExecute(data:string){
  const payload=('0x'+data.slice(10)) as Hex
  const bytes=(payload.length-2)/2
  const word=(offset:number)=>BigInt('0x'+payload.slice(2+offset*2,66+offset*2))
  check(bytes>=192&&bytes%32===0&&word(96)===160n)
  const count=Number(word(160))
  check(count>0&&count<=Math.floor((bytes-192)/96))
  let cursor=192+32*count
  for(let i=0;i<count;i++){
    check(cursor+32<=bytes&&word(192+32*i)===BigInt(cursor-192))
    const size=Number(word(cursor))
    check(size>=4&&size<=bytes-cursor-32)
    cursor+=32+32*Math.ceil(size/32)
  }
  check(cursor===bytes)
  const args=decodeAbiParameters(executeArgs,payload)
  check(encodeAbiParameters(executeArgs,args).toLowerCase()===payload.toLowerCase())
  return args
}
type Route={spender:Address;input:Address;output:Address;amount:bigint;deadline:bigint;nonce:bigint}
const fundArgs=parseAbiParameters('address,((address,uint256),uint256,uint256),bytes')
const vipArgs=parseAbiParameters('address,((address,uint256),uint256,uint256),bytes,bytes,uint256')
const v3Args=parseAbiParameters('address,uint256,bytes,uint256')
function nested(actions:readonly Hex[],route:Route){
 const [first,...rest]=actions
 const permitCheck=(recipient:Address,permit:readonly [readonly [Address,bigint],bigint,bigint],signature:Hex)=>{
  check(address(recipient)===route.spender&&address(permit[0][0])===route.input&&permit[0][1]===route.amount)
  check(permit[1]===route.nonce&&permit[2]===route.deadline&&signature==='0x')
 }
 const pathCheck=(path:Hex)=>{
  check(path.length===130&&path.slice(2,42).toLowerCase()===route.input.slice(2)&&path.slice(-40).toLowerCase()===route.output.slice(2))
 }
 const payload=(a:Hex)=>('0x'+a.slice(10)) as Hex
 if(first.startsWith('0x3036d6a6')){
  const args=decodeAbiParameters(vipArgs,payload(first))
  check(encodeAbiParameters(vipArgs,args)===payload(first).toLowerCase())
  permitCheck(args[0],args[1],args[3])
  pathCheck(args[2])
 }else{
  check(first.startsWith('0xc1fb425e'))
  const args=decodeAbiParameters(fundArgs,payload(first))
  check(encodeAbiParameters(fundArgs,args)===payload(first).toLowerCase())
  permitCheck(...args)
  const swap=rest.shift()
  check(swap&&swap.startsWith('0x8d68a156'))
  const trade=decodeAbiParameters(v3Args,payload(swap))
  check(encodeAbiParameters(v3Args,trade)===payload(swap).toLowerCase())
  check(address(trade[0])===route.spender&&trade[1]===1000000n)
  pathCheck(trade[2])
 }
 check(rest.length===0)
}

type ReviewQuery={wallet:Address;token:Address;nonceWord:bigint;digest:Hex}
async function readReviewState({wallet,token,nonceWord,digest}:ReviewQuery){
  const client=createPublicClient({chain:base,transport:http(process.env.PRIVATE_RPC_URL||'https://mainnet.base.org',{timeout:5000,retryCount:0})})
  if(await client.getChainId()!==8453)throw Error('Wrong stock network')
  const abi=parseAbi([
    'function ownerOf(uint256) view returns (address)',
    'function getNativeOwner() view returns (address)',
    'function getReplaySafeMessageHash(bytes32) view returns (bytes32)',
    'function nonceBitmap(address,uint256) view returns (uint256)',
    'function allowance(address,address) view returns (uint256)',
    'function balanceOf(address) view returns (uint256)'
  ])
  const [settler,owner,replayHash,bitmap,allowance,balance]=await client.multicall({allowFailure:false,contracts:[
    {address:registry,abi,functionName:'ownerOf',args:[2n]},
    {address:wallet,abi,functionName:'getNativeOwner'},
    {address:wallet,abi,functionName:'getReplaySafeMessageHash',args:[digest]},
    {address:permit2,abi,functionName:'nonceBitmap',args:[wallet,nonceWord]},
    {address:token,abi,functionName:'allowance',args:[wallet,permit2]},
    {address:token,abi,functionName:'balanceOf',args:[wallet]}
  ]})
  return {settler,owner,replayHash,bitmap,allowance,balance}
}

// Check the unsigned envelope only. Never return a signing payload or authorize the nested swap actions.
export function inspectStockEnvelope(raw:unknown,expected:{taker:string;signerAddress:string;fromToken:string;toToken:string;fromAmount:string}){
  const q=obj(raw),tx=obj(q.transaction),permit=obj(q.permit2),typed=obj(permit.eip712),domain=obj(typed.domain)
  const issues=obj(q.issues),message=obj(typed.message),allowed=obj(message.permitted),schema=obj(typed.types)
  check(q.liquidityAvailable===true&&issues.simulationIncomplete===false&&tx.value==='0')
  check(address(q.fromToken)===address(expected.fromToken)&&q.fromAmount===expected.fromAmount&&units(q.fromAmount)>0n)
  check(address(q.toToken)===address(expected.toToken)&&units(q.minToAmount)>0n&&units(q.minToAmount)<=units(q.toAmount))
  if(issues.allowance!==null)check(address(obj(issues.allowance).spender)===permit2)
  check(typed.primaryType==='PermitTransferFrom'&&domain.name==='Permit2'&&
    (domain.chainId===8453||domain.chainId==='8453')&&address(domain.verifyingContract)===permit2)
  for(const [name,fields] of Object.entries(types)){
    const supplied=schema[name]
    check(Array.isArray(supplied)&&supplied.length===fields.length&&fields.every((f,i)=>
      obj(supplied[i]).type===f.type&&obj(supplied[i]).name===f.name))
  }
  const spender=address(message.spender),deadline=units(message.deadline),nonce=units(message.nonce)
  check(spender===address(tx.to)&&address(allowed.token)===address(expected.fromToken)&&allowed.amount===expected.fromAmount)
  const digest=hashTypedData({domain:{name:'Permit2',chainId:8453,verifyingContract:permit2},types,primaryType:'PermitTransferFrom',
    message:{permitted:{token:address(allowed.token),amount:units(allowed.amount)},spender,nonce,deadline}})
  check(digest===permit.hash)
  check(typeof tx.data==='string'&&/^0x1fff991f(?:[0-9a-fA-F]{2}){160,30000}$/.test(tx.data))
  const [recipient,token,minimum,actions]=decodeExecute(tx.data)
  try{nested(actions,{spender,input:address(expected.fromToken),output:address(expected.toToken),amount:units(expected.fromAmount),deadline,nonce})}
  catch{throw Error("Invalid Base stock review")}
  check(address(recipient)===address(expected.taker)&&address(token)===address(expected.toToken)&&minimum===units(q.minToAmount))
  check(deadline>BigInt(Math.floor(Date.now()/1000)))
  return {spender,nonce,deadline,digest}
}

export async function inspectStockReview(raw:unknown,expected:{taker:string;signerAddress:string;fromToken:string;toToken:string;fromAmount:string},readState=readReviewState,requiredInput?:bigint){
  const {spender,nonce,deadline,digest}=inspectStockEnvelope(raw,expected)
  const state=await readState({wallet:address(expected.taker),token:address(expected.fromToken),nonceWord:nonce>>8n,digest})
  check(address(state.settler)===spender&&address(state.owner)===address(expected.signerAddress))
  const replayHash=hashTypedData({
    domain:{name:'Circle_SingleOwnerMSCA',version:'1.0.0',chainId:8453,verifyingContract:address(expected.taker)},
    types:{CircleSingleOwnerMSCAMessage:[{name:'hash',type:'bytes32'}]},
    primaryType:'CircleSingleOwnerMSCAMessage',message:{hash:digest}
  })
  check(state.replayHash===replayHash)
  check((state.bitmap&(1n<<(nonce&255n)))===0n)
  check(deadline>BigInt(Math.floor(Date.now()/1000)))
  const spend=units(expected.fromAmount)
  check(requiredInput===undefined||requiredInput>=spend)
  // Keep approval changes inside the eventual swap batch. Never request a standalone unlimited approval.
  const allowancePlan=state.allowance===spend?'exact':state.allowance===0n?'set-exact':'reset-then-set-exact'
  return {
    permit:'PermitTransferFrom',executable:false,needsAllowance:state.allowance!==spend,
    allowancePlan,approvalUnits:expected.fromAmount,needsFunding:state.balance<(requiredInput??spend),
    permitDeadlineSeconds:deadline.toString()
  } as const
}

// Rebuild the exact verified schema. Never forward unrecognized provider fields to a wallet.
export function stockPermitData(raw:unknown){
 const permit=obj(obj(raw).permit2),message=obj(obj(permit.eip712).message),allowed=obj(message.permitted)
 const data={domain:{name:'Permit2',chainId:8453,verifyingContract:permit2},types,primaryType:'PermitTransferFrom',
   message:{permitted:{token:address(allowed.token),amount:units(allowed.amount)},spender:address(message.spender),
     nonce:units(message.nonce),deadline:units(message.deadline)}} as const
 check(hashTypedData(data)===permit.hash)
 return JSON.stringify(data,(_,v)=>typeof v==='bigint'?String(v):v)
}
