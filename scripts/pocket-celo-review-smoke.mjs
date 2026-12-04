import assert from 'node:assert/strict'
import {generatePrivateKey,privateKeyToAccount} from 'viem/accounts'
import {recoverTypedDataAddress} from 'viem'
import {pocketCeloReview} from '../src/pocket/lib/pocketCeloReview.ts'

const account=privateKeyToAccount(generatePrivateKey())
const order={id:'chks_'+'1'.repeat(24),amount:'2000',expiresAt:new Date(Date.now()+90000).toISOString()}
const review={orderId:order.id,payer:account.address,rfqId:'rfq_fixture',merchantCngn:'2000',debitUsdt:'1.475',expiresAt:new Date(Date.now()+30000).toISOString()}
const signal=new AbortController().signal
const original=globalThis.fetch
let signed,requests=0
const wallet={address:account.address,getEthereumProvider:async()=>({request:async({method,params})=>{
 assert.equal(method,'eth_signTypedData_v4');assert.equal(params[0],account.address)
 signed=JSON.parse(params[1])
 assert.equal(signed.domain.name,'Textile Taker Control');assert.equal(Number(signed.domain.chainId),42220)
 assert.equal(signed.primaryType,'TakerControl');return account.signTypedData(signed)
}})}
try{
 globalThis.fetch=async(url,init)=>{
  assert(url.includes(order.id));assert.equal(init.headers.Authorization,'Bearer test')
  const {takerProof}=JSON.parse(init.body)
  if(++requests===1)return Response.json({code:'wallet_proof_required'},{status:409})
  assert.equal(takerProof.nonce,signed.message.nonce)
  assert.equal(await recoverTypedDataAddress({...signed,signature:takerProof.signature}),account.address)
  return Response.json({ok:true,review})
 }
 assert.deepEqual(await pocketCeloReview(order,'test',wallet,signal),review)
 assert.equal(requests,2)
 for(const changed of [{merchantCngn:'1999'},{payer:'0x'+'0'.repeat(40)},{expiresAt:new Date(0).toISOString()},{debitUsdt:'-1'}]){
  globalThis.fetch=async()=>Response.json({ok:true,review:{...review,...changed}})
  await assert.rejects(pocketCeloReview(order,'test',wallet,signal),/Refresh/)
 }
 globalThis.fetch=async()=>Response.json({code:'wallet_proof_required'},{status:409})
 await assert.rejects(pocketCeloReview(order,'test',{address:wallet.address,getEthereumProvider:()=>assert.fail('Automatic pricing must not open a signing prompt')},signal,false),{code:'wallet_proof_required'})
 globalThis.fetch=async()=>Response.json({code:'merchant_is_payer',error:'Use a different Pocket account.'},{status:409})
 await assert.rejects(pocketCeloReview(order,'test',wallet,signal,false),{code:'merchant_is_payer'})
}finally{globalThis.fetch=original}
console.log('PASS Pocket Celo review: wallet ownership proof, order amount, payer, positive debit and expiry.')
