import {createPublicClient, decodeEventLog, erc20Abi, formatUnits, getAddress, http, parseUnits} from 'viem'
import {celo} from 'viem/chains'
import {POCKET_CELO} from '../src/pocket/lib/pocketCelo.js'

// Read-only evidence for a specific merchant payout, independent of the payer's swap receipt.
export async function verifyMerchantCngn({payer, merchant, amount, hash}: {payer:string;merchant:string;amount:string;hash:`0x${string}`}, client = createPublicClient({
  chain: celo, transport: http(process.env.PRIVATE_RPC_URL_CELO || 'https://forno.celo.org', {retryCount: 0}),
})) {
  const from = getAddress(payer), to = getAddress(merchant)
  if (from === to || !/^0x[0-9a-f]{64}$/i.test(hash) || !/^\d{1,12}(\.\d{1,6})?$/.test(amount)) throw Error('Invalid merchant transfer details.')
  const token = POCKET_CELO.assets.cNGN
  const expected = parseUnits(amount, token.decimals)
  if (expected <= 0n || await client.getChainId() !== POCKET_CELO.chainId) throw Error('Invalid amount or network.')
  const receipt = await client.getTransactionReceipt({hash})
  if (receipt.status !== 'success' || receipt.transactionHash.toLowerCase() !== hash.toLowerCase()) throw Error('Transfer did not succeed.')
  const finalized = await client.getBlock({blockTag:'finalized'})
  if (receipt.blockNumber > finalized.number) throw Error('Transfer is awaiting finality.')
  const block = await client.getBlock({blockNumber:receipt.blockNumber})
  if (block.hash !== receipt.blockHash) throw Error('Transfer is no longer in the canonical block.')
  let paidByCustomer = 0n, merchantNet = 0n
  for (const log of receipt.logs) {
    if (log.removed || log.address.toLowerCase() !== token.address.toLowerCase()) continue
    if (log.topics[0]?.toLowerCase() !== '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef') continue
    const {args} = decodeEventLog({abi:erc20Abi,eventName:'Transfer',topics:log.topics,data:log.data})
    if (args.to === to) {
      merchantNet += args.value
      if (args.from === from) paidByCustomer += args.value
    }
    if (args.from === to) merchantNet -= args.value
  }
  if (paidByCustomer !== expected || merchantNet !== expected) throw Error('Merchant credit differs from the expected payment.')
  return {network:'celo',asset:token.symbol,amount:formatUnits(merchantNet,token.decimals),hash,blockTimestamp:Number(block.timestamp)}
}
