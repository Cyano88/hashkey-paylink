import {createPublicKey, verify} from 'node:crypto'
import {PublicKey, VersionedTransaction} from '@solana/web3.js'

function decode(raw: string) {
  if (typeof raw !== 'string' || raw.length > 1644) throw Error('Invalid World transaction size.')
  const bytes = Buffer.from(raw, 'base64')
  if (bytes.length > 1232 || bytes.toString('base64') !== raw) throw Error('Invalid World transaction encoding.')
  const tx = VersionedTransaction.deserialize(bytes)
  if (tx.message.version !== 0 || !Buffer.from(tx.serialize()).equals(bytes)) throw Error('Unsupported World transaction.')
  return tx
}

// The caller must first verify the economic effects and retain the exact reviewed
// bytes server-side. This check only establishes signer layout and message integrity.
export function inspectWorldSigningEnvelope(raw: string, wallet: PublicKey) {
  const tx = decode(raw)
  const keys = tx.message.staticAccountKeys
  if (tx.message.header.numRequiredSignatures !== 2 || tx.signatures.length !== 2 ||
      !keys[0].equals(wallet) || keys[1].equals(wallet) || tx.signatures.some(s => s.some(Boolean))) {
    throw Error('Unexpected World signing envelope.')
  }
  return tx
}

export function verifyWorldWalletSignature(reviewedRaw: string, signedRaw: string, wallet: PublicKey) {
  const original = inspectWorldSigningEnvelope(reviewedRaw, wallet)
  const signed = decode(signedRaw)
  const message = Buffer.from(original.message.serialize())
  if (!message.equals(Buffer.from(signed.message.serialize())) || signed.signatures.length !== 2 ||
      signed.signatures[1].some(Boolean)) throw Error('World order changed after review.')
  const key = createPublicKey({type:'spki', format:'der', key:Buffer.concat([
    Buffer.from('302a300506032b6570032100','hex'), wallet.toBuffer(),
  ])})
  if (!verify(null,message,key,signed.signatures[0])) throw Error('Wallet signature did not match the World order.')
}
