import {AddressLookupTableAccount, Connection, Keypair, PublicKey} from '@solana/web3.js'
import {currentBitcoinMarket, inspectBitcoinOrder} from '../api/pocket/world-predictions.ts'

const wallet = process.argv[2] ? new PublicKey(process.argv[2]) : Keypair.generate().publicKey
const rpc = new Connection(process.env.SOLANA_RPC_URL || 'https://api.mainnet-beta.solana.com', 'confirmed')
const ataProgram = new PublicKey('ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL')
const market = await currentBitcoinMarket()

async function inspectAccounts(order) {
  const lookups = order.lookupTables
  const keys = [...order.staticAccounts]
  const tables = lookups.length
    ? await rpc.getMultipleAccountsInfo(lookups.map(t => new PublicKey(t.address)))
    : []
  for (const group of ['writable', 'readonly']) {
    lookups.forEach((lookup, i) => {
      const table = tables[i]
      if (!table || table.owner.toBase58() !== 'AddressLookupTab1e1111111111111111111111111') throw Error('Invalid lookup table.')
      const {addresses} = AddressLookupTableAccount.deserialize(table.data)
      keys.push(...lookup[group].map(index => addresses[index].toBase58()))
    })
  }
  const mints = [order.inputMint, order.outcomeMint].map(key => new PublicKey(key))
  const accounts = await rpc.getMultipleAccountsInfo(mints)
  const associated = mints.map((mint, i) => {
    if (!accounts[i]) throw Error('Mint unavailable.')
    return PublicKey.findProgramAddressSync([wallet.toBuffer(), accounts[i].owner.toBuffer(), mint.toBuffer()], ataProgram)[0].toBase58()
  })
  return order.instructions.filter(ix => ix.program === 'DF1ow4tspfHX9JwWJsAb9epbkA8hmpSEAtxXy1V27QBH' && ix.dataHex.startsWith('f8c69e91e17587c8')).map(ix => {
    const accounts = ix.accounts.map(index => keys[index])
    return {authorityIsWallet: accounts[3] === wallet.toBase58(), walletUsdcIndex: accounts.indexOf(associated[0]), walletOutcomeIndex: accounts.indexOf(associated[1])}
  })
}

for (const side of ['up','down']) {
  const order = await inspectBitcoinOrder(market, side, '1000000', wallet)
  console.log(JSON.stringify({market:market.ticker, side, inputUnits:order.inputUnits, swapTerms:order.swapTerms, accounts:await inspectAccounts(order)}))
}
