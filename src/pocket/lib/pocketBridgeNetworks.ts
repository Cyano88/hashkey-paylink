import { networkEnabled } from '../../lib/networkAvailability'
import type { PocketBridgeNetwork } from '../api/pocketBridgeClient'

// Manual bridging supports all Pocket rails. Payment top-up policy is separate.
export const POCKET_BRIDGE_NETWORKS: readonly PocketBridgeNetwork[] = (['base', 'arbitrum', 'arc', 'solana', 'ethereum', 'polygon'] as const).filter(networkEnabled)
const networkLabels = {base:'Base', arbitrum:'Arbitrum', arc:'Arc', solana:'Solana', ethereum:'Ethereum', polygon:'Polygon', xlayer:'X Layer', bsc:'BNB Chain', celo:'Celo'} satisfies Record<import('./pocketCrossBridgeAssets').CrossBridgeNetwork,string>
type NetworkId=keyof typeof networkLabels
const networkIds=new Map<string,NetworkId>()
for(const id of Object.keys(networkLabels) as NetworkId[]){
 networkIds.set(id,id)
 networkIds.set(networkLabels[id].toLowerCase(),id)
}
networkIds.set('bnb','bsc')
export function pocketNetworkId(value:string){return networkIds.get(value.trim().toLowerCase())}
export function pocketBridgeNetworkLabel(network:string):string {
  const id=pocketNetworkId(network);return id?networkLabels[id]:''
}
export function pocketBridgeConfirmationMessage(destination:string) {
  const label=pocketBridgeNetworkLabel(destination)
  return label ? 'Confirming on '+label+'.' : 'Confirming transfer.'
}
export const pocketBridgeDestinations = (source: PocketBridgeNetwork) => POCKET_BRIDGE_NETWORKS.filter(network => network !== source)
export const savedPocketBridgeNetwork = (value: string | null): PocketBridgeNetwork => POCKET_BRIDGE_NETWORKS.includes(value as PocketBridgeNetwork) ? value as PocketBridgeNetwork : 'base'
