import {stockOrderId} from './read-purchase.mjs'
import {concatHex,getAddress,isHash,recoverTypedDataAddress,size} from 'viem'
import {directHash} from '../../api/pocket/base-earn-direct.ts'

export function eligibilityData(orderId,policy){
 if(!isHash(orderId))throw Error('Invalid order ID')
 return {domain:{name:'Pocket Stock Eligibility',version:'1',chainId:8453,verifyingContract:getAddress(policy)},
  primaryType:'StockEligibility',types:{StockEligibility:[{name:'orderId',type:'bytes32'}]},message:{orderId}}
}

export async function attachEligibility(spec,proof,{policy,reviewer}){
 if(size(spec.hookData)!==256||typeof proof!=='string'||!/^0x[0-9a-f]{128}1[bc]$/i.test(proof))
  throw Error('Invalid eligibility approval')
 const typed=eligibilityData(directHash(spec),policy)
 if(await recoverTypedDataAddress({...typed,signature:proof})!==getAddress(reviewer))
  throw Error('Unrecognized reviewer')
 return {...spec,hookData:concatHex([spec.hookData,proof])}
}

export async function attachSplitEligibility(specs,proof,{policy,reviewer}){
 if(specs.length!==2||specs.some(s=>size(s.hookData)!==448)||typeof proof!=='string'||!/^0x[0-9a-f]{128}1[bc]$/i.test(proof))
  throw Error('Invalid split approval')
 const typed=eligibilityData(stockOrderId(specs),policy)
 if(await recoverTypedDataAddress({...typed,signature:proof})!==getAddress(reviewer))
  throw Error('Unrecognized reviewer')
 return specs.map(s=>({...s,hookData:concatHex([s.hookData,proof])}))
}
