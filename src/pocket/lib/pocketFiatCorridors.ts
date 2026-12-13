export type PocketFiatCurrency = 'NGN' | 'UGX' | 'KES'
export type PocketFiatCountry = 'NG' | 'UG' | 'KE'
export const pocketFiatCurrency = (country: unknown): PocketFiatCurrency => country === 'KE' ? 'KES' : country === 'UG' ? 'UGX' : 'NGN'
export function normalizePayoutAccount(value: unknown, currency: PocketFiatCurrency = 'NGN') {
  const digits = String(value ?? '').replace(/\D/g, '')
  if (currency === 'KES') return /^\d{1,32}$/.test(String(value ?? '').trim()) ? String(value).trim() : ''
  if (currency === 'NGN') return /^\d{10}$/.test(digits) ? digits : ''
  const international = digits.startsWith('0') ? '256' + digits.slice(1) : digits.length === 9 ? '256' + digits : digits
  return /^256[37]\d{8}$/.test(international) ? international : ''
}
export function validPayoutCurrency(value: unknown): value is PocketFiatCurrency { return value === 'NGN' || value === 'UGX' || value === 'KES' }
