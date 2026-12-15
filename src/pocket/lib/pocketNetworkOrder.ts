import { networkEnabled } from '../../lib/networkAvailability'
/** Stable display order. Does not choose routes, enable networks or change selection. */
export const POCKET_NETWORK_DISPLAY_ORDER = ['base','arc','xlayer','bsc','arbitrum','solana','polygon','ethereum'] as const
export function pocketNetworkRank(network: string): number {
  const key=network.toLowerCase().replace(/[\s_-]/g,'')
  const normalized=key==='earnonxlayer'?'xlayer':key==='bnb'||key==='bnbchain'?'bsc':key
  const index=(POCKET_NETWORK_DISPLAY_ORDER as readonly string[]).indexOf(normalized)
  return index<0?POCKET_NETWORK_DISPLAY_ORDER.length:index
}
export function sortPocketNetworks<T>(items: readonly T[], network:(item:T)=>string):T[] {
  return items.filter(item=>networkEnabled(network(item))).sort((a,b)=>pocketNetworkRank(network(a))-pocketNetworkRank(network(b)))
}
