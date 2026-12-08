import type {SVGProps} from 'react'
import {pocketCashIconPaths} from '../lib/pocketCashIcon'
export default function PocketCashIcon(props:SVGProps<SVGSVGElement>){
 return <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.5} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" data-pocket-cash-icon {...props}>{pocketCashIconPaths.map(d=><path key={d} d={d}/>)}</svg>
}
