import {assertCrossBridgeRollout,crossBridgeAssets,crossBridgeNetwork,crossBridgePair,type CrossBridgeNetwork} from './pocketCrossBridgeAssets'
export type CrossBridgeSelection={source:CrossBridgeNetwork;destination:CrossBridgeNetwork;from:string;to:string}
export function crossBridgeSelectionKey(s:CrossBridgeSelection){assertCrossBridgeRollout(s.source,s.destination);crossBridgePair(s.source,s.destination,s.from,s.to);return [s.source,s.from,s.destination,s.to].join(':')}
export function changeCrossBridgeNetwork(s:CrossBridgeSelection,side:'source'|'destination',value:CrossBridgeNetwork):CrossBridgeSelection{
 crossBridgeNetwork(value)
 if(value===s[side==='source'?'destination':'source'])return reverseCrossBridgeNetworks(s)
 const assetKey=side==='source'?'from':'to',allowed=crossBridgeAssets(value)
 const next={...s,[side]:value,[assetKey]:allowed.some(t=>t.symbol===s[assetKey])?s[assetKey]:'USDC'}
 crossBridgeSelectionKey(next);return next
}
export function changeCrossBridgeAsset(s:CrossBridgeSelection,side:'from'|'to',asset:string):CrossBridgeSelection{
 const next={...s,[side]:asset};crossBridgeSelectionKey(next);return next
}
export function reverseCrossBridgeSelection(s:CrossBridgeSelection):CrossBridgeSelection{
 if(!canReverseCrossBridgeTokens(s))return s
 const next={...s,from:s.to,to:s.from};crossBridgeSelectionKey(next);return next
}

/** Change network direction atomically. Retain each token where supported,
 * otherwise use that network's USDC; the caller clears the old amount/quote. */
export function reverseCrossBridgeNetworks(s:CrossBridgeSelection):CrossBridgeSelection{
 const next={source:s.destination,destination:s.source,
  from:crossBridgeAssets(s.destination).some(t=>t.symbol===s.from)?s.from:'USDC',
  to:crossBridgeAssets(s.source).some(t=>t.symbol===s.to)?s.to:'USDC'}
 crossBridgeSelectionKey(next);return next
}

export function canReverseCrossBridgeTokens(s:CrossBridgeSelection){
 return s.from!==s.to&&crossBridgeAssets(s.source).some(t=>t.symbol===s.to)&&crossBridgeAssets(s.destination).some(t=>t.symbol===s.from)
}
