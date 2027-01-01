import assert from 'node:assert/strict'
import {Keypair,PublicKey,TransactionInstruction,TransactionMessage,VersionedTransaction} from '@solana/web3.js'
import {inspectWorldSigningEnvelope,verifyWorldWalletSignature} from '../api/pocket/world-prediction-signature.ts'

const user=Keypair.generate(), lander=Keypair.generate()
// Synthetic blockhash and program keep this fixture distinct from a live order.
function fixture(data=1){
  const ix=new TransactionInstruction({programId:PublicKey.default,
    keys:[{pubkey:lander.publicKey,isSigner:true,isWritable:false}],data:Buffer.from([data])})
  return new VersionedTransaction(new TransactionMessage({payerKey:user.publicKey,
    recentBlockhash:PublicKey.default.toBase58(),instructions:[ix]}).compileToV0Message())
}
const raw=tx=>Buffer.from(tx.serialize()).toString('base64')
const tx=fixture(),approved=raw(tx)
inspectWorldSigningEnvelope(approved,user.publicKey)
assert.throws(()=>inspectWorldSigningEnvelope(approved,lander.publicKey))
assert.throws(()=>verifyWorldWalletSignature(approved,approved,user.publicKey))
tx.sign([user]);verifyWorldWalletSignature(approved,raw(tx),user.publicKey)
const changed=fixture(2);changed.sign([user])
assert.throws(()=>verifyWorldWalletSignature(approved,raw(changed),user.publicKey))
tx.sign([lander]);assert.throws(()=>verifyWorldWalletSignature(approved,raw(tx),user.publicKey))
console.log('PASS wallet partial signature, reviewed bytes, signer identity and empty Lander slot')
