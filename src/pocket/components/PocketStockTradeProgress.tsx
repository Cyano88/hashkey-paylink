import { Loader2 } from './PocketIcons'
import type { StockTradeStage } from '../lib/pocketStockSubmission'
export type StockTradeProgress = { stage: StockTradeStage; prepared: boolean; submitted: boolean }
export default function PocketStockTradeProgress({ progress }: { progress: StockTradeProgress }) {
 if (['idle','failed','completed'].includes(progress.stage)) return null
 const label = progress.stage === 'approving' ? 'Approving stock access' : progress.stage === 'preparing' ? 'Preparing your trade' : progress.stage === 'confirming' ? 'Confirming on X Layer' : 'Submitting your trade'
 return <div role="status" aria-live="polite" className="mb-4 flex items-center justify-center gap-2 text-xs text-gray-500 dark:text-gray-400">
   <Loader2 aria-hidden="true" className="h-4 w-4 animate-spin motion-reduce:animate-none"/>
   <span>{label}</span>
 </div>
}
