import { PocketSkeletonBar } from './PocketContentSkeletons'
export default function PocketAmountShimmer({ label = 'Loading amount', className = '' }: { label?: string; className?: string }) {
 return <span role="status" aria-label={label} aria-busy="true" className={'inline-flex h-[1em] max-w-full items-center align-[-0.1em] ' + className}><PocketSkeletonBar className="h-3 max-h-full w-24 max-w-full" /></span>
}
