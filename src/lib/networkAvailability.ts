// Rollout for new network selections and live data. Keep historical identifiers decodable.
// Apply to chain identifiers only. ETH on Base is still an active asset.
const paused: ReadonlySet<string> = new Set(['ethereum', 'arbitrum', 'polygon', 'celo'])
const aliases = new Map<string, string>([
  ['1','ethereum'], ['eth','ethereum'], ['mainnet','ethereum'], ['ethereummainnet','ethereum'],
  ['42161','arbitrum'], ['arb','arbitrum'], ['arbitrumone','arbitrum'], ['arbmainnet','arbitrum'],
  ['137','polygon'], ['poly','polygon'], ['matic','polygon'], ['polygonpos','polygon'],
  ['42220','celo'], ['celomainnet','celo'],
])
export function networkEnabled(network: unknown): boolean {
  const value = String(network).trim().toLowerCase().replace(/^eip155:/, '').replace(/[-_ ]/g, '')
  const key = /^0x[0-9a-f]+$/.test(value) ? String(Number(value)) : value
  return !paused.has(aliases.get(key) ?? key)
}
