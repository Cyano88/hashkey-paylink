import {toDataSuffix} from '@celo/attribution-tags'
import {concat,type Hex} from 'viem'

/** Loops-issued ERC-8021 tag for Agents Open for Business. */
export const LOOPS_CELO_ATTRIBUTION_CODE='celo_11ecf7df0d1c'
const LOOPS_CELO_ATTRIBUTION_SUFFIX=toDataSuffix(LOOPS_CELO_ATTRIBUTION_CODE)

export function appendLoopsCeloTag(data:Hex):Hex{
 if(!/^0x(?:[a-f\d]{2})+$/i.test(data))throw Error('Celo transaction data is invalid.')
 return concat([data,LOOPS_CELO_ATTRIBUTION_SUFFIX])
}