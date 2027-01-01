import type { Request, Response } from 'express'
import { PaycrestRequestError } from '../paycrest-pos.js'
import { verifyBankUser } from './bank-auth.js'
import { rateLimit } from '../rate-limit.js'
import { verifyNgPosBankAccount } from '../ng-pos.js'
import {
  localCurrencyProfileRepository,
  ProfileNameConflictError,
  type ProfileRepository,
  type VerifiedProfileUser,
} from '../local-currency-profile.js'
import {
  isPocketBankVerifyData,
  isPocketBankVerifyRequest,
  type PocketErrorCode,
} from '../../src/pocket/lib/pocketSchemas.js'

type PocketBankVerifyHandlerDependencies = {
  verifyUser(req: Request): Promise<VerifiedProfileUser>
  verifyAccount(body: Record<string, unknown>): Promise<unknown>
  repository?: ProfileRepository
}

export function createPocketBankVerifyHandler(dependencies: PocketBankVerifyHandlerDependencies) {
  const owners = new WeakMap<Request, string>()
  const byOwner = rateLimit({ name: 'pocket-bank-lookup-owner', windowMs: 60_000, max: 20, key: req => owners.get(req)! })
  const running = new Map<string, Promise<unknown>>()
  return async function pocketBankVerifyHandler(req: Request, res: Response) {
    function fail(status: number, code: PocketErrorCode, message: string, retryable: boolean, field?: string, reason?: 'BANK_ACCOUNT_MISMATCH'|'BANK_ACCOUNT_INVALID') {
      return res.status(status).json({
        ok: false,
        error: { code, message, retryable, ...(field ? { field } : {}), ...(reason ? { reason } : {}) },
      })
    }

    if (req.method !== 'POST') return fail(405, 'VALIDATION_FAILED', 'Method not allowed.', false)

    const started = performance.now()
    try {
      const { userId } = await dependencies.verifyUser(req)
      const verified = performance.now()
      if (!userId) return fail(401, 'AUTH_REQUIRED', 'Sign in again.', false)
      if(req.body?.confirm_profile_name===true)return fail(410,'FORBIDDEN','Bank-name enrollment has been retired. Complete identity verification in Pocket.',false)
      if (!isPocketBankVerifyRequest(req.body)) {
        return fail(400, 'VALIDATION_FAILED', ['TZS','KES'].includes(req.body?.currency) ? 'Check the account or mobile money number and provider.' : req.body?.currency === 'UGX' ? 'Enter a valid Uganda mobile money number and provider.' : 'Enter a valid bank and 10-digit account number.', false, 'bankAccount')
      }
      const { bank_code, bank_name, account_number } = req.body
      const key = JSON.stringify([userId, req.body.currency ?? 'NGN', bank_code, bank_name, account_number])
      const existing = running.get(key)
      if (!existing) {
        owners.set(req, userId)
        let allowed = false
        byOwner(req, res, () => { allowed = true })
        if (!allowed) return
      }
      const lookup = existing ?? dependencies.verifyAccount(req.body).finally(() => running.delete(key))
      if (!existing) running.set(key, lookup)
      const data = await lookup
      if (!isPocketBankVerifyData(data)) {
        throw Object.assign(new Error('Bank provider returned an invalid verification result.'), { status: 502 })
      }
      if (dependencies.verifyUser === verifyBankUser) console.info('[bank-lookup-ms]', JSON.stringify({auth:Math.round(verified-started),provider:Math.round(performance.now()-verified)}))
      return res.json({ ok: true, ...data })
    } catch (error) {
      if (error instanceof PaycrestRequestError) {
        const {code,status} = error
        const inputError = code === 'BANK_ACCOUNT_MISMATCH' || code === 'BANK_ACCOUNT_INVALID'
        console.info('[bank-lookup-failed]', JSON.stringify({status, reason:inputError ? code : 'provider', total:Math.round(performance.now()-started)}))
        if (inputError) return fail(400,'VALIDATION_FAILED',code === 'BANK_ACCOUNT_MISMATCH'
          ? 'Account number does not match this bank.' : 'Check the bank and account number.',false,'bankAccount',code)
        // Preserve retryability without forwarding provider text or blaming the recipient.
        if ([400,404,422].includes(status)) return fail(400,'PROVIDER_UNAVAILABLE','Could not verify these details.',true,'bankAccount')
        return fail(status === 429 ? 429 : 503,status === 429 ? 'RATE_LIMITED' : 'PROVIDER_UNAVAILABLE','Lookup temporarily unavailable.',true,'bankAccount')
      }
      const normalized = error as Error & { status?: number }
      if (normalized.status === 400) return fail(400, 'VALIDATION_FAILED', normalized.message, false, 'bankAccount')
      if (normalized.status === 401) return fail(401, 'AUTH_REQUIRED', normalized.message, false)
      if (normalized.status === 403) return fail(403, 'FORBIDDEN', normalized.message, false)
      if (normalized instanceof ProfileNameConflictError || normalized.status === 409) return fail(409, 'VERSION_CONFLICT', normalized.message, false, 'bankAccount')
      if (normalized.status === 429) return fail(429, 'RATE_LIMITED', 'Account lookup is busy.', true)
      if ((normalized.status ?? 0) >= 500) return fail(503, 'PROVIDER_UNAVAILABLE', normalized.message, true)
      return fail(500, 'INTERNAL_ERROR', normalized.message || 'Account verification failed.', true)
    }
  }
}

export default createPocketBankVerifyHandler({
  verifyUser: verifyBankUser,
  verifyAccount: verifyNgPosBankAccount,
  repository: localCurrencyProfileRepository,
})
