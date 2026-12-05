import {Keypair, PublicKey} from '@solana/web3.js'
import {currentBitcoinMarket, inspectBitcoinOrder} from '../api/pocket/world-predictions.ts'

const wallet = process.argv[2] ? new PublicKey(process.argv[2]) : Keypair.generate().publicKey
const market = await currentBitcoinMarket()
console.log('Bitcoin market', market.ticker, 'closes', new Date(market.closesAt*1000).toISOString())
for (const side of ['up','down']) {
  console.log(await inspectBitcoinOrder(market, side, '1000000'))
  console.log(await inspectBitcoinOrder(market, side, '1000000', wallet))
}
