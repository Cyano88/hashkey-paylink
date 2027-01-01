const currencies = {NG:'NGN', UG:'UGX', KE:'KES', TZ:'TZS'} as const
export type PocketFiatCountry = keyof typeof currencies
export type PocketFiatCurrency = typeof currencies[PocketFiatCountry]
export function validPayoutCountry(value: unknown): value is PocketFiatCountry {
  return typeof value === 'string' && Object.hasOwn(currencies, value)
}
export function pocketFiatCurrency(country: unknown): PocketFiatCurrency {
  return validPayoutCountry(country) ? currencies[country] : 'NGN'
}
export function validPayoutCurrency(value: unknown): value is PocketFiatCurrency {
  return Object.values(currencies).some(currency => currency === value)
}

const mobilePrefixes: Partial<Record<PocketFiatCurrency, string>> = {
  UGX:'256', KES:'254', TZS:'255',
}
export function mobilePayout(currency: PocketFiatCurrency, code: unknown) {
  if (currency === 'KES') return code === 'SAFAKEPC' || code === 'AIRTKEPC'
  if (currency === 'TZS') return code === 'TIGOTZPC' || code === 'AIRTTZPC' || code === 'HALOTZPC'
  return currency !== 'NGN'
}
export function normalizePayoutAccount(value: unknown, currency: PocketFiatCurrency = 'NGN', code?: unknown) {
  const input = String(value ?? '').trim()
  if (!/^[+]?[\d -]+$/.test(input)) return ''
  const digits = input.replace(/\D/g, '')
  if (currency === 'NGN') return /^\d{10}$/.test(digits) ? digits : ''
  if (!mobilePayout(currency, code)) return /^\d{1,32}$/.test(input) ? input : ''
  const prefix = mobilePrefixes[currency]
  if (!prefix) return ''
  const local = digits.length === 12 && digits.startsWith(prefix) ? digits.slice(3)
    : digits.length === 10 && digits.startsWith('0') ? digits.slice(1) : digits
  if (currency === 'UGX' && !/^[37]/.test(local)) return ''
  return /^[1-9]\d{8}$/.test(local) ? prefix + local : ''
}
