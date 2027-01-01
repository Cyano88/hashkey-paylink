export function PocketSkeletonBar({ className = '' }: { className?: string }) {
  return <span aria-hidden="true" className={`pocket-shimmer block rounded-lg bg-gray-200/80 dark:bg-white/[0.08] ${className}`} />
}

export function PocketRecipientLookup({ label }: { label: string }) {
  return <span role="status" aria-label={label} className="absolute right-4 top-1/2 flex h-4 w-4 -translate-y-1/2 items-center justify-center text-gray-500 dark:text-gray-400"><PocketSkeletonBar className="pocket-lookup-glow h-4 w-4 rounded-full" /></span>
}

export function PocketQuoteSkeleton({ label = 'Updating amount', rows = 3 }: { label?: string; rows?: number }) {
  return <div role="status" aria-label={label} aria-busy="true" className="space-y-4 rounded-2xl bg-gray-50 p-4 dark:bg-[#121212]">
    {Array.from({ length: rows }, (_, index) => <div key={index} className="flex items-center justify-between gap-5"><PocketSkeletonBar className="h-3 w-24" /><PocketSkeletonBar className="h-3 w-20" /></div>)}
  </div>
}
export function PocketInlineRowsSkeleton({ label, rows = 3 }: { label: string; rows?: number }) {
  return <div role="status" aria-label={label} aria-busy="true" className="space-y-4">
    {Array.from({ length: rows }, (_, index) => <div key={index} aria-hidden="true" className="flex items-center justify-between gap-5"><PocketSkeletonBar className="h-3 w-24" /><PocketSkeletonBar className="h-3 w-20" /></div>)}
  </div>
}
export function PocketListSkeleton({ label, rows = 2 }: { label: string; rows?: number }) {
  return <div role="status" aria-label={label} aria-busy="true" className="divide-y divide-gray-100 dark:divide-[#262626]">
    {Array.from({ length: rows }, (_, index) => <div key={index} aria-hidden="true" className="flex min-h-20 items-center justify-between gap-4 py-4">
      <span className="flex-1 space-y-2"><PocketSkeletonBar className="h-3 w-36" /><PocketSkeletonBar className="h-2.5 w-24" /></span>
      <PocketSkeletonBar className="h-3 w-16" />
    </div>)}
  </div>
}
export function PocketLoadingField({ label, cards = false }: { label: string; cards?: boolean }) {
  return <div role="status" aria-label={label} aria-busy="true" className={cards ? 'mt-2 grid grid-cols-2 gap-2' : 'mt-2'}>
    {cards ? [0, 1, 2, 3].map(index => <div key={index} className="space-y-3 rounded-2xl border border-gray-100 p-3 dark:border-[#262626]"><PocketSkeletonBar className="h-3 w-3/4" /><PocketSkeletonBar className="h-3 w-1/2" /></div>) : <PocketSkeletonBar className="h-12 w-full rounded-xl" />}
    <span className="sr-only">{label}</span>
  </div>
}

export function PocketBillsSkeleton({view='airtime'}:{view?:'airtime'|'data'|'tv'|'electricity'}) {
  return <section role="status" aria-label="Loading bills" aria-busy="true" className="flex min-h-0 flex-1 flex-col gap-3">
    <span className="sr-only">Loading bills</span>
    <div aria-hidden="true" className="flex shrink-0 items-center justify-between rounded-[22px] bg-white px-4 py-3 dark:bg-[#0D0D0D]"><span className="text-xs text-gray-500">Available cash</span><PocketSkeletonBar className="h-5 w-20" /></div>
    <div aria-hidden="true" className="min-h-0 flex-1 space-y-3 overflow-hidden py-1">
      <p className="text-xs text-gray-500">Provider</p>
      <PocketSkeletonBar className="h-4 w-28" />
    </div>
    {view!=='data'&&<div className="shrink-0 pt-2"><button type="button" disabled className="pocket-cta-primary w-full">Continue</button></div>}
  </section>
}

export function PocketNotificationsSkeleton() {
  return <section role="status" aria-label="Loading notifications" aria-busy="true" className="mt-7 space-y-3">
    <span className="sr-only">Loading notifications</span>
    {[0, 1, 2].map(index => <div key={index} aria-hidden="true" className="space-y-3 rounded-[24px] bg-white p-4 shadow-sm dark:bg-[#121212] dark:shadow-none">
      <div className="flex items-center justify-between gap-4"><PocketSkeletonBar className="h-3 w-36" /><PocketSkeletonBar className="h-5 w-20 rounded-full" /></div>
      <PocketSkeletonBar className="h-2.5 w-28" /><PocketSkeletonBar className="h-2.5 w-40" /><PocketSkeletonBar className="h-6 w-24" />
    </div>)}
  </section>
}
