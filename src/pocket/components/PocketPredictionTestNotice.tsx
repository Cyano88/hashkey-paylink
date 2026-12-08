import {useState} from 'react'

export default function PocketPredictionTestNotice({onProceed}:{onProceed:()=>void}){
  const [adult,setAdult]=useState(false)
  return <main className="fixed inset-0 z-[100] flex items-center justify-center overflow-y-auto bg-[#F5F5F7] px-5 py-8 dark:bg-black">
    <section aria-labelledby="pocket-preview-title" className="w-full max-w-md rounded-[28px] bg-white p-6 shadow-[0_20px_70px_rgba(15,23,42,0.12)] dark:bg-[#111113]">
      <p className="text-xs font-semibold uppercase tracking-[0.14em] text-gray-500">Pocket by Hash PayLink</p>
      <h1 id="pocket-preview-title" className="mt-3 text-2xl font-semibold tracking-tight text-gray-950 dark:text-white">Scoped web preview</h1>
      <p className="mt-4 text-sm leading-6 text-gray-600 dark:text-gray-300">This limited release is for testing Predict the Market, powered by World on Solana.</p>
      <p className="mt-3 text-sm leading-6 text-gray-600 dark:text-gray-300">Send, Receive, Bills, Cards, Profile, and deposits on Base, Solana, or Arc are available. Convert, XPay, Travel eSIM, and Stocks remain locked in this preview while we prepare our Apple App Store and Google Play listings.</p>
      <div className="mt-6 rounded-2xl bg-gray-50 p-4 dark:bg-white/[0.05]">
        <p className="text-sm font-semibold text-gray-950 dark:text-white">18+ only. Gamble responsibly.</p>
        <p className="mt-1 text-xs leading-5 text-gray-500 dark:text-gray-400">Prediction markets involve risk. Availability may vary by region.</p>
        <label className="mt-4 flex cursor-pointer items-start gap-3 text-sm leading-5 text-gray-700 dark:text-gray-200">
          <input type="checkbox" checked={adult} onChange={event=>setAdult(event.target.checked)} className="mt-1 h-4 w-4 shrink-0 accent-gray-950" />
          <span>I confirm that I am at least 18 and may access this service in my region.</span>
        </label>
      </div>
      <button type="button" disabled={!adult} onClick={onProceed} className="pocket-cta-primary mt-6 w-full disabled:cursor-not-allowed disabled:opacity-40">Proceed</button>
    </section>
  </main>
}
