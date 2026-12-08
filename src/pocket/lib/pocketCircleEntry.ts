// A matching login may restore a Circle session. This marker alone never opens Pocket.
const key = 'pocket.circle.verified-login.v1'

export function circleLoginScope(token: string | null, userId: string, email: string) {
  try {
    if (!token || !userId || !email) return ''
    const payload = JSON.parse(atob(token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/')))
    return payload.sub === userId && typeof payload.sid === 'string' && payload.sid
      ? JSON.stringify([userId, email, payload.sid])
      : ''
  } catch {
    return ''
  }
}

export function mayRestoreCircleLogin(scope: string) {
  try { return Boolean(scope) && localStorage.getItem(key) === scope } catch { return false }
}

export function rememberCircleLogin(scope: string) {
  try {
    if (scope) localStorage.setItem(key, scope)
    else localStorage.removeItem(key)
  } catch {
    // A future launch will require Circle verification.
  }
}
