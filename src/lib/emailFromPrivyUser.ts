export function emailFromPrivyUser(user: unknown) {
  if (!user || typeof user !== 'object') return ''
  const directEmail = (user as { email?: { address?: unknown } }).email?.address
  if (typeof directEmail === 'string') return directEmail
  const linkedAccounts = (user as { linkedAccounts?: unknown }).linkedAccounts
  if (!Array.isArray(linkedAccounts)) return ''
  for (const account of linkedAccounts) {
    if (!account || typeof account !== 'object') continue
    const record = account as { type?: unknown; address?: unknown; email?: unknown }
    if (record.type === 'email' && typeof record.address === 'string') return record.address
    if (record.type === 'google_oauth' && typeof record.email === 'string') return record.email
    if (typeof record.email === 'string') return record.email
  }
  return ''
}
