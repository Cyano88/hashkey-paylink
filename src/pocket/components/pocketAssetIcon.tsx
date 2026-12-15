import { pocketNativeAsset } from '../lib/pocketNativeAssets'

const marks: Record<string, string> = {
  USDC: '/brand/usdc-circle-logo.png', USDT: '/brand/usdt.svg', USDT0: '/brand/usdt.svg',
  EURC: '/brand/eurc.png', USDE: '/brand/usde.svg', USDG: '/brand/usdg.png',
  BNB: '/brand/bnb.svg', CELO: '/brand/celo-logo.svg',
}

export function pocketAssetIcon(symbol: string) {
  const code = symbol.toUpperCase()
  const source = pocketNativeAsset(code)?.icon ?? marks[code]
  return source
    ? <img src={source} alt="" className="h-5 w-5 shrink-0 rounded-full object-contain grayscale contrast-200 dark:invert" />
    : <span aria-hidden="true" className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-gray-900 text-[11px] font-semibold text-white dark:bg-white dark:text-gray-900">{code === 'CNGN' ? '₦' : code.slice(0, 1)}</span>
}
