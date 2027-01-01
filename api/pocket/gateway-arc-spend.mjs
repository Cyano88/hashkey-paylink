//  Build from a server-approved Arc -> Base USDC plan, never from client typed data.
import {isAddress,zeroAddress,padHex,hashTypedData} from 'viem'
import {isDeepStrictEqual} from 'node:util'
import {checkArcSignature} from './gateway-arc-signature.mjs'
function requireMatch(v){if(!v)throw Error('Recheck Gateway transfer')}
const fields=(type,...names)=>names.map(name=>({name,type}))
const uint=s=>typeof s==='string'&&/^(0|[1-9][0-9]{0,77})$/.test(s)&&BigInt(s)<2n**256n
const word=x=>padHex(x.toLowerCase(),{size:32})
const addresses=['sourceContract','destinationContract','sourceToken','destinationToken','sourceDepositor','destinationRecipient','sourceSigner','destinationCaller']
export function buildSpend(p,intent,{height,available}){
  const {depositor,recipient,value,salt,maxBlockHeight,maxFee}=p
  requireMatch([depositor,recipient].every(a=>typeof a==='string'&&isAddress(a)&&a!==zeroAddress))
  requireMatch([value,maxFee,maxBlockHeight,available,height].every(uint)&&BigInt(value)>0n&&BigInt(height)>0n&&
    BigInt(maxBlockHeight)>BigInt(height)&&BigInt(value)+BigInt(maxFee)<=BigInt(available))
  requireMatch(typeof salt==='string'&&/^0x[0-9a-f]{64}$/.test(salt)&&BigInt(salt)>0n)
  const spec={version:1,sourceDomain:26,destinationDomain:6,
    sourceContract:word('0x77777777dcc4d5a8b6e418fd04d8997ef11000ee'),
    destinationContract:word('0x2222222d7164433c4c09b0b0d809a9b52c04c205'),
    sourceToken:word('0x3600000000000000000000000000000000000000'),
    destinationToken:word('0x833589fcd6edb6e08f4c7c32d4f71b54bda02913'),
    sourceDepositor:word(depositor),destinationRecipient:word(recipient),sourceSigner:word(depositor),
    destinationCaller:word(zeroAddress),value,salt,hookData:'0x'}
  const message={maxBlockHeight,maxFee,spec}
  const normalized={...intent,spec:{...intent.spec}}
  for(const k of addresses){
    const x=normalized.spec[k]
    requireMatch(typeof x==='string'&&/^0x(?:[a-f0-9]{40}|[a-f0-9]{64})$/i.test(x))
    normalized.spec[k]=word(x)
  }
  requireMatch(isDeepStrictEqual(normalized,message))
  return gatewayTypedData(message)
}
export function gatewayTypedData(message){
  const data={domain:{name:'GatewayWallet',version:'1'},primaryType:'BurnIntent',message,
    types:{EIP712Domain:fields('string','name','version'),
      BurnIntent:[...fields('uint256','maxBlockHeight','maxFee'),...fields('TransferSpec','spec')],
      TransferSpec:[...fields('uint32','version','sourceDomain','destinationDomain'),...fields('bytes32',...addresses),
        ...fields('uint256','value'),...fields('bytes32','salt'),...fields('bytes','hookData')]}}
  return {data,digest:hashTypedData(data)}
}
export async function verifySpend(p,intent,fresh,approval,client){
  const {digest}=buildSpend(p,intent,fresh)
  requireMatch(approval.owner&&approval.owner===p.owner&&approval.wallet?.address?.toLowerCase()===p.depositor.toLowerCase())
  requireMatch(await checkArcSignature({...approval,digest},client))
  return {digest,contractSigner:true}
}
