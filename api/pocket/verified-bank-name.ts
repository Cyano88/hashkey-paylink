import { mobilePayout, validPayoutCurrency } from '../../src/pocket/lib/pocketFiatCorridors.js'
import type { Request } from 'express'
import { localCurrencyProfileRepository, verifiedPrivyUser, type ProfileRepository, type VerifiedProfileUser } from '../local-currency-profile.js'
import { verifyNgPosBankAccount } from '../ng-pos.js'
import { isPocketBankVerifyData } from '../../src/pocket/lib/pocketSchemas.js'

export function normalizeBankLegalName(value: unknown) {
  return String(value ?? '').normalize('NFKC').toLocaleLowerCase().replace(/[^\p{L}\p{N} ]/gu, '').split(/\s+/).filter(Boolean).sort().join(' ')
}

export type VerifiedBankNameDependencies = {
  verifyUser(req: Request): Promise<VerifiedProfileUser>
  profiles: ProfileRepository
  verifyAccount(body: Record<string, unknown>): Promise<unknown>
}

async function verifyPocketBankAccount(
  req: Request,
  body: Record<string, unknown>,
  dependencies: VerifiedBankNameDependencies,
) {
  const identity = await dependencies.verifyUser(req)
  const profile = await dependencies.profiles.get(identity.userId)
  if (!profile || !(profile.kycLevel==='basic'||profile.kycLevel==='advanced'||profile.nameStatus==='kyc_verified'&&profile.resolvedName)) {
    throw Object.assign(new Error('Complete Basic identity verification in Pocket first.'), { status: 403 })
  }
  const verification = await dependencies.verifyAccount(body)
  if (!isPocketBankVerifyData(verification)) {
    throw Object.assign(new Error('Bank provider returned an invalid verification result.'), { status: 502 })
  }
  return { identity, profile, verification }
}

const defaultDependencies: VerifiedBankNameDependencies = {
  verifyUser: verifiedPrivyUser,
  profiles: localCurrencyProfileRepository,
  verifyAccount: verifyNgPosBankAccount,
}

export async function verifyBankPayoutBeneficiary(
  req: Request,
  body: Record<string, unknown>,
  dependencies: VerifiedBankNameDependencies = defaultDependencies,
  identity?: VerifiedProfileUser,
) {
  const result = await verifyPocketBankAccount(req, body, identity ? { ...dependencies, verifyUser: async () => identity } : dependencies)
  if (result.verification.name_required && (!validPayoutCurrency(body.currency) || !mobilePayout(body.currency, body.bank_code) || typeof body.account_name !== 'string' || body.account_name.trim().length < 2 || body.account_name.trim().length > 160 || body.account_name.trim().toUpperCase() === 'OK')) {
    throw Object.assign(new Error('Enter the recipient name registered with the mobile money provider.'), { status: 400 })
  }
  return result
}

export async function assertBankAccountMatchesPocketName(
  req: Request,
  body: Record<string, unknown>,
  dependencies: VerifiedBankNameDependencies = defaultDependencies,
) {
  const { identity, profile, verification } = await verifyPocketBankAccount(req, body, dependencies)
  if(profile.nameStatus!=='kyc_verified'||!profile.resolvedName)throw Object.assign(new Error('Verified account ownership is required for this receiving setup. Contact Pocket support.'),{status:403})
  if (verification.name_required) throw Object.assign(new Error('This provider does not verify account ownership. Use an account that returns your registered name.'), { status: 403 })
  if (normalizeBankLegalName(verification.account_name) !== normalizeBankLegalName(profile.resolvedName)) {
    throw Object.assign(new Error('This account belongs to a different verified name. Use an account in your verified name.'), { status: 403 })
  }
  return { identity, profile, verification }
}
