import {getAddress,isAddress,zeroAddress,hashTypedData} from 'viem'
import {stockCashSpec} from '../../api/pocket/base-stock-funding.ts'
import {directHash} from '../../api/pocket/base-earn-direct.ts'
import {eligibilityData,attachEligibility} from './eligibility.mjs'
import {guardian} from './deployment.mjs'
import {EVM_PLATFORM_TREASURY} from '../../src/lib/platformFees.ts'

const name='pocket-stock-reviewer-v1'
function required(ok){if(!ok)throw Error('Stock reviewer unavailable')}
async function client(env){
 const apiKeyId=env.POCKET_STOCKS_CDP_KEY_ID?.trim()
 const apiKeySecret=env.POCKET_STOCKS_CDP_KEY_SECRET?.trim()
 const walletSecret=env.POCKET_STOCKS_CDP_WALLET_SECRET?.trim()
 required(apiKeyId&&apiKeySecret&&walletSecret)
 const {CdpClient}=await import('@coinbase/cdp-sdk')
 return new CdpClient({apiKeyId,apiKeySecret,walletSecret,debugging:false}).evm
}

// Only the explicit one-time setup command can create the named account.
export async function reviewerAddress(create=false,env=process.env,connect=client){
 try{
  const evm=await connect(env)
  const account=create===true?await evm.getOrCreateAccount({name}):await evm.getAccount({name})
  const address=getAddress(account.address)
  required(![zeroAddress,guardian,EVM_PLATFORM_TREASURY].some(a=>getAddress(a)===address))
  return address
 }catch{throw Error('Stock reviewer unavailable')}
}

export async function managedReviewer({wrapper,policy,reviewer,clock,authorize,env=process.env,connect=client}){
 try{
  const pins=[wrapper,policy,reviewer,guardian,EVM_PLATFORM_TREASURY]
  required(pins.every(a=>isAddress(a)&&a!==zeroAddress)&&new Set(pins.map(a=>getAddress(a))).size===pins.length)
  const evm=await connect(env)
  const account=await evm.getAccount({name})
  required(getAddress(account.address)===getAddress(reviewer))
  return {policy,reviewer,async issue(owner,input,expected){
   try{
    const order=structuredClone(input)
    required(owner&&order.symbol==='NVDAc'&&order.deadline>clock()+5)
    const spec=stockCashSpec(order,wrapper,clock())
    const id=directHash(spec)
    const typed=eligibilityData(id,policy)
    required(hashTypedData(typed)===hashTypedData(expected))
    required(await authorize(owner,structuredClone(order),id)===true&&order.deadline>clock()+5)
    // Rebuild locally. Never forward caller-provided typed data to a signing service.
    const result=await evm.signTypedData({address:getAddress(reviewer),...typed})
    const sig=result.signature
    required(typeof sig==='string'&&/^0x[0-9a-f]{128}(?:00|01|1b|1c)$/i.test(sig))
    const proof=/0[01]$/.test(sig)?sig.slice(0,-2)+(sig.endsWith('00')?'1b':'1c'):sig
    await attachEligibility(spec,proof,{policy,reviewer})
    required(order.deadline>clock()+5)
    return proof
   }catch{throw Error('Stock reviewer unavailable')}
  }}
 }catch{throw Error('Stock reviewer unavailable')}
}
