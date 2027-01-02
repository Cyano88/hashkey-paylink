import {agreementVersion,businessAgreement,areas} from '../src/developer/businessAgreement.js'
import {marketplacePortalBalances} from './marketplace/portal-balances.js'
import {marketplaceKeyAccess} from './marketplace/key-access.js'
import {validBuilderCountry} from '../src/lib/builderCountries.js'
import {productDisplayName} from '../src/lib/retiredProductPresentation.js'
import {builderProfilesForProjects,projectBuilderProfileId,validBuilderProfileId,builderProfileReady,type BuilderProfile} from '../src/lib/builderProfiles.js'
import {verificationComplete, productionCapabilities, productionVerificationAllows, type DeveloperAccountType} from '../src/lib/developerAccess.js'
import {createDeveloperSandboxHandler} from './developer-sandbox.js'
import{normalizeReceiptEmailSettings,defaultReceiptEmailSettings,type ReceiptEmailSettings}from'../src/lib/receiptEmailSettings.js'
import {developerReceivingWallets} from './developer-receiving-wallets.js'
import {normalizeBscCheckoutConfig,type BscCheckoutConfig} from '../src/lib/bscCheckoutConfig.js'
import {checkoutRailEnabled} from './checkout-rail-rollout.js'
import {acceptedCheckoutAssets,normalizeCheckoutAcceptance,type CheckoutAcceptance} from '../src/lib/checkoutAcceptance.js'
import { isValidSolanaAddress } from '../src/lib/solanaAddress.js'
import {manageAppRemoval} from './developer-app-removal.js'
import {changeTeam, teamIndex, teamRole, type Membership} from './developer-team.js'
import {readPaymentTotals} from './developer-payment-totals.js'
import {listDeveloperPayments} from './developer-payments.js'
import {verificationEmpty,publicVerification,verificationAllowsLive,assertVerificationEditable,normalizeBusinessApplication,validateBusinessSubmission,sealVerification,openVerification,inspectBusinessDocument,storeBusinessDocument,readBusinessDocument,deleteBusinessDocument,type VerificationRecord} from './developer-verification.js'
import {operationsPolicy,isOperationsFounder,requestedWorkspace} from './operations-policy.js'
import {loadOperationsTeam} from './operations-team-store.js'
import {operationsRequestPolicy} from './operations-policy.js'
import {isLocalSettlement,developerSettlementCurrency,ugandaMobileMoneyProviders,type DeveloperSettlementMode} from '../src/lib/developerSettlement.js'
import {normalizePayoutAccount} from '../src/pocket/lib/pocketFiatCorridors.js'
import {requirePocketBasicKyc,readPocketKycLevel} from './pocket/kyc-level.js'
import { authorizeOperations } from './operations-policy.js'
import { currentXLayerCheckoutConfig, isXLayerCheckoutAsset, normalizeXLayerCheckoutConfig, type XLayerCheckoutConfig } from '../src/lib/xlayerCheckoutConfig.js'
import { verifyOperationsSection } from './operations-access.js'
import { effectiveProductCapabilities, isSelectableDeveloperProduct, needsSettlementRouting, type ProductCapability } from '../src/lib/developerProducts.js'
import { developerEnvironment } from './developer-environment.js'
import { isAgentCheckoutNetwork, developerProductNetworks } from '../src/lib/developerNetworkPolicy.js'
import { listDeveloperActivity } from './developer-activity-store.js'
import { cliRequestScope, resolveCliGrant } from './developer-cli-grants.js'
import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'
import { lookup } from 'node:dns/promises'
import { BlockList, type LookupFunction } from 'node:net'
import { request as httpsRequest } from 'node:https'
import type { Request, Response } from 'express'
import { PrivyClient, type User } from '@privy-io/server-auth'
import { getAddress, isAddress } from 'viem'
import { hasRenderDurableStore, mutateDurableJson, readDurableJson } from './render-durable-store.js'
import { createPaycrestOfframpOrder, isPaycrestConfigured, listPaycrestInstitutions, resolvePaycrestOfframpAvailability, verifyPaycrestAccount, type PaycrestInstitution } from './paycrest-pos.js'

const STORE_KEY = (process.env.DEVELOPER_PROJECT_STORE_KEY ?? 'hashpaylink:developer-projects:v1').trim()
const NETWORKS = ['base', 'arc', 'arbitrum', 'solana', 'ethereum', 'polygon'] as const
type DeveloperNetwork = typeof NETWORKS[number]
type SettlementMode = DeveloperSettlementMode
type DeveloperEnvironment = 'test' | 'live'
export type DeveloperCheckoutMode = 'human' | 'agentic'
export type DeveloperCapability = ProductCapability
export type ArcAgreementPilotPolicy = {
  status: 'draft_only' | 'approved' | 'disabled'
  maxAgreementUsdc: string
  dailyVolumeUsdc: string
  maxActiveAgreements: number
  maxDurationSeconds: number
  updatedAt: string
  updatedBy: string
  approvedAt?: string
  approvedBy?: string
  disabledAt?: string
  disabledBy?: string
  reason?: string
}

type DeveloperKey = {
  id: string
  name: string
  prefix: string
  digest: string
  environment: DeveloperEnvironment
  createdAt: string
  lastUsedAt?: string
  revokedAt?: string
  scopes?: Array<'project:read' | 'checkout:read' | 'checkout:create' | 'agreement:read' | 'agreement:create' | 'agreement:recipient' | 'agreement:fund' | 'xstocks-agreement:read' | 'wallet:connect' | 'wallet:arc' | 'wallet:stocks:read' | 'wallet:swap' | 'xstocks-agreement:create'>
  expiresAt?: string
  createdByGrant?: string
  operationId?: string
  requestDigest?: string
}

type DeveloperProject = {
  dashboardArchive?: {throughSequence:string; paymentIds:string[]; archivedAt:string}
  businessPausedAt?:string
  team?: Membership[]
  profileCountry?: string
  builderProfileId?: string
  accountType?: DeveloperAccountType
  verificationBeforeLive?: boolean
  personalKycVerified?: boolean
  receiptEmails?: ReceiptEmailSettings
  removal?: {status:'closed'|'deleted';at:string;by:string}
  directoryProfile?: {enabled:boolean; introduction:string}
  businessVerification?: VerificationRecord
  profileChanges?: Array<{at:string;actor:string;reason:string;fromProfileId:string;toProfileId:string;accountType:DeveloperAccountType;country?:string;verification?:VerificationRecord;personalKycVerified?:boolean}>
  id: string
  ownerId: string
  ownerEmail: string
  name: string
  website: string
  brandImageUrl?: string
  useCase: string
  checkoutMode?: DeveloperCheckoutMode
  capabilities?: DeveloperCapability[]
  productSettingsVersion?: number
  acceptedAssets?: CheckoutAcceptance
  checkoutDefaultNetwork?: 'xlayer' | 'bsc'
  celoCheckout?: {recipient:string}
  bscCheckout?: BscCheckoutConfig
  xlayerCheckout?: XLayerCheckoutConfig
  settlementMode: SettlementMode
  settlementStatus: 'ready' | 'review_required'
  operationalStatus?: 'active' | 'suspended'
  suspendedAt?: string
  suspendedBy?: string
  suspensionReason?: string
  arcMainnetChainId?: 5042
  arcAgreementPilot?: ArcAgreementPilotPolicy
  networks: DeveloperNetwork[]
  defaultNetwork: DeveloperNetwork
  recipients: Partial<Record<DeveloperNetwork, string>>
  refundAddress: string
  allowedOrigins: string[]
  webhookUrl: string
  webhookSecretCipher: string
  bankCode: string
  bankName: string
  bankAccountName: string
  bankAccountLast4: string
  bankAccountCipher: string
  bankVerifiedAt?: string
  keys: DeveloperKey[]
  operations?: Array<{
    id: string
    action: 'activated' | 'suspended' | 'reactivated' | 'arc_pilot_approved' | 'arc_pilot_disabled' | 'cli_key_created' | 'cli_key_revoked' | 'app_closed' | 'app_deleted' | 'profile_type_changed'
    actor: string
    reason?: string
    details?: Record<string, string | number | boolean>
    createdAt: string
  }>
  webhookDeliveries?: Array<{ id: string; event: string; status: 'delivered' | 'failed'; responseStatus?: number; attemptedAt: string; error?: string }>
  createdAt: string
  updatedAt: string
}

type DeveloperStore = { businessProfiles?: Record<string, BuilderProfile & {ownerId:string}>; projects: Record<string, DeveloperProject>; profiles?: Record<string, { name: string; role: string; updatedAt: string }> }

export type DeveloperCheckoutPolicy = {
  profileCountry?:string
  accountType?: DeveloperAccountType
  acceptedAssets?: CheckoutAcceptance
  checkoutDefaultNetwork?: 'xlayer' | 'bsc'
  celoCheckout?: {recipient:string}
  bscCheckout?: BscCheckoutConfig
  xlayerCheckout?: XLayerCheckoutConfig
  swapPermission?: boolean
  partnerId: string
  ownerId?: string
  ownerEmail?: string
  merchantName: string
  brandImageUrl?: string
  allowedOrigins: string[]
  defaultNetwork: DeveloperNetwork
  paymentOptions: Array<{ network: DeveloperNetwork; recipient: string }>
  stablecoinPaymentOptions?: Array<{network:DeveloperNetwork;recipient:string}>
  payerOptions?: Array<{network:string;asset:string}>
  payerDefaultNetwork?: DeveloperNetwork
  settlementMode: SettlementMode
  environment: DeveloperEnvironment
  checkoutMode: DeveloperCheckoutMode
  capabilities: DeveloperCapability[]
  webhookConfigured: boolean
  arcAgreementPilot?: ArcAgreementPilotPolicy
  nairaSettlement?: {
    bankCode: string
    bankName: string
    accountName: string
    accountNumber: string
    refundAddress: string
  }
  projectManaged: true
}

type VerifiedDeveloper = { userId: string; email: string }
import {businessLogos,logoPixels} from './business-logos.js'
type Dependencies = {
  logos?:typeof businessLogos
  marketplaceQuoteRead?:()=>Promise<import('./marketplace/bank-quote-service.js').BankQuoteRequests|undefined>
  marketplaceRead?:()=>Promise<import('./marketplace/repository.js').MarketplaceStore|undefined>
  receivingWallets?: typeof developerReceivingWallets
  removal?: typeof manageAppRemoval
  operationsEnv?: () => NodeJS.ProcessEnv
  activity?: typeof listDeveloperActivity
  requireVerification?: () => boolean
  documents?: {write:typeof storeBusinessDocument;read:typeof readBusinessDocument;remove:typeof deleteBusinessDocument}
  hasStore: () => boolean
  read: (key: string) => Promise<DeveloperStore | undefined>
  mutate: (key: string, update: (current: DeveloperStore | undefined) => DeveloperStore) => Promise<DeveloperStore>
  verify: (req: Request) => Promise<VerifiedDeveloper>
  validateWebhook: (url: string) => Promise<void>
  paycrestReady: () => boolean
  listBanks: (currency?: 'NGN' | 'UGX') => Promise<PaycrestInstitution[]>
  readIdentity?: typeof readPocketKycLevel
  requireLocalPayoutEligibility?: typeof requirePocketBasicKyc
  verifyBank: (input: { institution: string; accountIdentifier: string; currency?: 'NGN' | 'UGX' }) => Promise<string>
  portalSecret: () => string
  adminEmails: () => string
  adminUserIds: () => string
  createProjectId: () => string
  createKeyId: () => string
  createSecret: (prefix: string) => string
  now: () => Date
}

function clean(value: unknown, max: number) {
  return String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, max)
}

function bearerToken(req: Request) {
  return String(req.headers.authorization ?? '').match(/^Bearer\s+(.+)$/i)?.[1]?.trim() ?? ''
}

function linkedEmail(user: User) {
  for (const account of user.linkedAccounts ?? []) {
    if (account.type === 'email' && typeof account.address === 'string') return account.address.trim().toLowerCase()
  }
  return ''
}

export async function verifyDeveloper(req: Request): Promise<VerifiedDeveloper> {
  const appId = (process.env.PRIVY_APP_ID ?? process.env.VITE_PRIVY_APP_ID ?? '').trim()
  const secret = (process.env.PRIVY_APP_SECRET ?? '').trim()
  if (!appId || !secret) throw Object.assign(new Error('Developer authentication is not configured.'), { status: 503 })
  const token = bearerToken(req)
  if (!token) throw Object.assign(new Error('Sign in to manage developer projects.'), { status: 401 })
  try {
    const client = new PrivyClient(appId, secret)
    const claims = await client.verifyAuthToken(token)
    const user = await client.getUserById(claims.userId)
    if (req.query?.workspace || req.query?.resource === 'admin' || String(req.body?.action??'').startsWith('admin-')) await loadOperationsTeam(req)
    return { userId: claims.userId, email: linkedEmail(user) }
  } catch (cause) {
    if ((cause as {status?:number}).status===503) throw cause
    throw Object.assign(new Error('Your developer session is invalid or expired.'), { status: 401, cause })
  }
}

const blockedWebhookAddresses = new BlockList()
blockedWebhookAddresses.addSubnet('0.0.0.0', 8, 'ipv4')
blockedWebhookAddresses.addSubnet('10.0.0.0', 8, 'ipv4')
blockedWebhookAddresses.addSubnet('100.64.0.0', 10, 'ipv4')
blockedWebhookAddresses.addSubnet('127.0.0.0', 8, 'ipv4')
blockedWebhookAddresses.addSubnet('169.254.0.0', 16, 'ipv4')
blockedWebhookAddresses.addSubnet('172.16.0.0', 12, 'ipv4')
blockedWebhookAddresses.addSubnet('192.168.0.0', 16, 'ipv4')
blockedWebhookAddresses.addSubnet('198.18.0.0', 15, 'ipv4')
blockedWebhookAddresses.addSubnet('224.0.0.0', 4, 'ipv4')
blockedWebhookAddresses.addSubnet('240.0.0.0', 4, 'ipv4')
blockedWebhookAddresses.addAddress('::', 'ipv6')
blockedWebhookAddresses.addAddress('::1', 'ipv6')
blockedWebhookAddresses.addSubnet('fc00::', 7, 'ipv6')
blockedWebhookAddresses.addSubnet('fe80::', 10, 'ipv6')
blockedWebhookAddresses.addSubnet('ff00::', 8, 'ipv6')

export async function validatePublicWebhookDestination(value: string) {
  await resolvePublicWebhookDestination(value)
}

export function pinnedPublicWebhookLookup(address: string, family: number): LookupFunction {
  return (_hostname, options, callback) => {
    if (options.all) {
      callback(null, [{ address, family }])
      return
    }
    callback(null, address, family)
  }
}

export async function resolvePublicWebhookDestination(value: string) {
  const url = new URL(value)
  if (url.protocol !== 'https:' || url.username || url.password) throw Object.assign(new Error('Webhook URLs must use public HTTPS endpoints.'), { status: 400 })
  const hostname = url.hostname.replace(/^\[|\]$/g, '').toLowerCase()
  if (hostname === 'localhost' || hostname.endsWith('.localhost') || hostname.endsWith('.local')) {
    throw Object.assign(new Error('Webhook URLs must use public HTTPS endpoints.'), { status: 400 })
  }
  let addresses: Array<{ address: string; family: number }>
  try {
    addresses = await lookup(hostname, { all: true, verbatim: true })
  } catch (cause) {
    throw Object.assign(new Error('Webhook hostname could not be resolved.'), { status: 400, cause })
  }
  if (!addresses.length || addresses.some(item => blockedWebhookAddresses.check(item.address, item.family === 6 ? 'ipv6' : 'ipv4'))) {
    throw Object.assign(new Error('Webhook URLs must use public HTTPS endpoints.'), { status: 400 })
  }
  return { url, address: addresses[0].address, family: addresses[0].family }
}

async function postPublicWebhook(value: string, payload: string, headers: Record<string, string>) {
  const destination = await resolvePublicWebhookDestination(value)
  return new Promise<number>((resolve, reject) => {
    const request = httpsRequest(destination.url, {
      method: 'POST',
      headers: { ...headers, 'content-length': Buffer.byteLength(payload).toString() },
      servername: destination.url.hostname,
      timeout: 10_000,
      lookup: pinnedPublicWebhookLookup(destination.address, destination.family),
    }, response => {
      response.resume()
      response.once('end', () => resolve(response.statusCode ?? 0))
    })
    request.once('timeout', () => request.destroy(new Error('Webhook delivery timed out.')))
    request.once('error', reject)
    request.end(payload)
  })
}

const defaults: Dependencies = {
  logos:businessLogos,
  readIdentity: readPocketKycLevel,
  requireVerification: () => true,
  operationsEnv: () => process.env,
  hasStore: hasRenderDurableStore,
  read: readDurableJson,
  mutate: (key, update) => mutateDurableJson<DeveloperStore>(key, update),
  verify: verifyDeveloper,
  validateWebhook: validatePublicWebhookDestination,
  paycrestReady: isPaycrestConfigured,
  listBanks: currency => listPaycrestInstitutions(currency ?? 'NGN'),
  verifyBank: verifyPaycrestAccount,
  portalSecret: () => (process.env.DEVELOPER_PORTAL_SECRET ?? '').trim(),
  adminEmails: () => (process.env.DEVELOPER_ADMIN_EMAILS ?? '').trim(),
  adminUserIds: () => (process.env.DEVELOPER_ADMIN_USER_IDS ?? '').trim(),
  createProjectId: () => `dev_${randomUUID().replace(/-/g, '').slice(0, 18)}`,
  createKeyId: () => `key_${randomUUID().replace(/-/g, '').slice(0, 16)}`,
  createSecret: prefix => `${prefix}_${randomBytes(24).toString('base64url')}`,
  now: () => new Date(),
}

function normalizedOrigin(value: unknown) {
  const text = clean(value, 300)
  if (!text) return ''
  try {
    const url = new URL(text)
    if (url.protocol !== 'https:' && !(url.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(url.hostname))) return ''
    return url.origin
  } catch {
    return ''
  }
}

function normalizedHttpsUrl(value: unknown, allowEmpty = true) {
  const text = clean(value, 300)
  if (!text && allowEmpty) return ''
  try {
    const url = new URL(text)
    if (url.protocol !== 'https:' && !(url.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(url.hostname))) return ''
    return url.toString()
  } catch {
    return ''
  }
}

function normalizedBrandImageUrl(value: unknown, website: string) {
  const text = clean(value, 400)
  if (!text) return ''
  try {
    const url = new URL(text)
    const websiteUrl = new URL(website)
    const localDevelopment = url.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(url.hostname)
    if ((url.protocol !== 'https:' && !localDevelopment) || url.username || url.password || url.origin !== websiteUrl.origin) return ''
    return /\.(?:png|webp|jpe?g)$/i.test(url.pathname) ? url.toString() : ''
  } catch {
    return ''
  }
}

function normalizedWebhookUrl(value: unknown) {
  const text = clean(value, 300)
  if (!text) return ''
  try {
    const url = new URL(text)
    return url.protocol === 'https:' && !url.username && !url.password ? url.toString() : ''
  } catch {
    return ''
  }
}

function validRecipient(value: unknown, network?: string) {
  const address = clean(value, 80)
  if(network === 'solana') return isValidSolanaAddress(address) ? address : ''
  return isAddress(address) && address.toLowerCase() !== '0x0000000000000000000000000000000000000000' ? getAddress(address) : ''
}

function keyDigest(secret: string, apiKey: string) {
  return createHmac('sha256', secret).update(apiKey).digest('hex')
}

function encryptValue(secret: string, value: string) {
  if (!value) return ''
  const key = createHash('sha256').update(`developer-portal:${secret}`).digest()
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', key, iv)
  const encrypted = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()])
  return [iv, cipher.getAuthTag(), encrypted].map(item => item.toString('base64url')).join('.')
}

function decryptValue(secret: string, value: string) {
  if (!value) return ''
  const [ivText, tagText, encryptedText] = value.split('.')
  if (!ivText || !tagText || !encryptedText) throw new Error('Encrypted project value is invalid.')
  const key = createHash('sha256').update(`developer-portal:${secret}`).digest()
  const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(ivText, 'base64url'))
  decipher.setAuthTag(Buffer.from(tagText, 'base64url'))
  return Buffer.concat([decipher.update(Buffer.from(encryptedText, 'base64url')), decipher.final()]).toString('utf8')
}

function safeDigestEqual(left: string, right: string) {
  if (left.length !== right.length) return false
  return timingSafeEqual(Buffer.from(left, 'utf8'), Buffer.from(right, 'utf8'))
}

function retainDeveloperKeys(keys: DeveloperKey[], now: number) {
  const active = keys.filter(key => !key.revokedAt && (!key.expiresAt || Date.parse(key.expiresAt) > now))
  const activeIds = new Set(active.map(key => key.id))
  const inactive = keys.filter(key => !activeIds.has(key.id)).slice(-Math.max(1, 50 - active.length))
  const retained = new Set([...active, ...inactive].map(key => key.id))
  return keys.filter(key => retained.has(key.id))
}

function projectPublic(project: DeveloperProject, includeOperations = false) {
  const arcAgreementPilot = project.arcAgreementPilot
    ? includeOperations
      ? project.arcAgreementPilot
      : {
          status: project.arcAgreementPilot.status,
          maxAgreementUsdc: project.arcAgreementPilot.maxAgreementUsdc,
          dailyVolumeUsdc: project.arcAgreementPilot.dailyVolumeUsdc,
          maxActiveAgreements: project.arcAgreementPilot.maxActiveAgreements,
          maxDurationSeconds: project.arcAgreementPilot.maxDurationSeconds,
          updatedAt: project.arcAgreementPilot.updatedAt,
        }
    : undefined
  return {
    id: project.id,
    profileCountry: project.profileCountry,
    builderProfileId: projectBuilderProfileId(project),
    accountType: project.accountType ?? 'business',
    verificationBeforeLive: project.verificationBeforeLive,
    productionAccess: productionVerificationAllows(project),
    enabledCapabilities: productionCapabilities(project),
    personalKycVerified: project.personalKycVerified === true,
    removal: project.removal ? {status:project.removal.status,at:project.removal.at}:undefined,
    businessVerification: publicVerification(project.businessVerification),
    name: productDisplayName(project.id, project.name),
    ownerEmail: project.ownerEmail,
    website: project.website,
    brandImageUrl: project.brandImageUrl ?? '',
    receiptEmails: {...defaultReceiptEmailSettings,...project.receiptEmails,enabled:true},
    useCase: project.useCase,
    checkoutMode: projectCheckoutMode(project),
    capabilities: effectiveProductCapabilities(project),
    productSettingsVersion: project.productSettingsVersion,
    acceptedAssets: project.acceptedAssets,
    checkoutDefaultNetwork: project.checkoutDefaultNetwork,
    celoCheckout: project.celoCheckout,
    bscCheckout: project.bscCheckout,
    bscCheckoutActivated: checkoutRailEnabled('bsc',project.id),
    xlayerCheckoutActivated: checkoutRailEnabled('xlayer',project.id),
    xlayerCheckout: currentXLayerCheckoutConfig(project.xlayerCheckout),
    settlementMode: project.settlementMode,
    settlementStatus: project.settlementStatus,
    operationalStatus: project.operationalStatus === 'suspended' ? 'suspended' : 'active',
    arcAgreementPilot,
    arcMainnetChainId: project.arcMainnetChainId,
    suspendedAt: project.suspendedAt,
    suspensionReason: project.suspensionReason,
    ...(includeOperations ? {
      suspendedBy: project.suspendedBy,
      operations: (project.operations ?? []).slice(-50),
    } : {}),
    networks: project.networks,
    defaultNetwork: project.defaultNetwork,
    recipients: project.recipients,
    refundAddress: project.refundAddress,
    allowedOrigins: project.allowedOrigins,
    webhookUrl: project.webhookUrl,
    webhookConfigured: Boolean(project.webhookSecretCipher),
    bankCode: project.bankCode,
    bankName: project.bankName,
    bankAccountName: project.bankAccountName,
    bankAccountLast4: project.bankAccountLast4,
    bankVerifiedAt: project.bankVerifiedAt,
    keys: project.keys.map(key => ({ id: key.id, name: key.name, prefix: key.prefix, environment: key.environment, createdAt: key.createdAt, lastUsedAt: key.lastUsedAt, revokedAt: key.revokedAt, scopes: key.scopes, expiresAt: key.expiresAt, createdByGrant: key.createdByGrant })),
    webhookDeliveries: (project.webhookDeliveries ?? []).slice(-20),
    createdAt: project.createdAt,
    updatedAt: project.updatedAt,
  }
}

function findOwnedProject(store: DeveloperStore | undefined, projectId: string, ownerId: string) {
  const project = store?.projects?.[projectId]
  return project?.ownerId === ownerId ? project : undefined
}

export async function verifyDeveloperProjectOwner(req: Request, projectIdValue: string) {
  const projectId = clean(projectIdValue, 80)
  if (!/^dev_[a-z0-9]{8,64}$/i.test(projectId)) {
    throw Object.assign(new Error('Developer project id is invalid.'), { status: 400 })
  }
  if (!defaults.hasStore()) {
    throw Object.assign(new Error('Developer project storage is unavailable.'), { status: 503 })
  }
  const identity = await verifyDeveloper(req)
  const project = findOwnedProject(await defaults.read(STORE_KEY), projectId, identity.userId)
  if (!project) {
    throw Object.assign(new Error('Developer project was not found.'), { status: 404 })
  }
  return {
    id: project.id,
    ownerId: project.ownerId,
    email: identity.email,
    name: productDisplayName(project.id, project.name),
    checkoutMode: projectCheckoutMode(project),
    capabilities: effectiveProductCapabilities(project) as DeveloperCapability[],
    operationalStatus: project.operationalStatus === 'suspended' ? 'suspended' as const : 'active' as const,
  }
}

function requestedNetworks(value: unknown) {
  if (!Array.isArray(value)) return []
  const networks = value.map(item => clean(item, 20).toLowerCase()).filter((item): item is DeveloperNetwork => NETWORKS.includes(item as DeveloperNetwork))
  return Array.from(new Set(networks))
}

function requestedCheckoutMode(value: unknown): DeveloperCheckoutMode | '' {
  const mode = clean(value, 20).toLowerCase()
  return mode === 'human' || mode === 'agentic' ? mode : ''
}

function projectCheckoutMode(project: Pick<DeveloperProject, 'checkoutMode'>): DeveloperCheckoutMode {
  return project.checkoutMode === 'agentic' ? 'agentic' : 'human'
}

function requestedCapabilities(value: unknown, checkoutMode: DeveloperCheckoutMode): DeveloperCapability[] {
  if (value === undefined) return ['hosted_checkout']
  if (!Array.isArray(value)) throw Object.assign(new Error('Choose at least one payment option.'), { status: 400 })
  const allowed = new Set<DeveloperCapability>(
    checkoutMode === 'agentic'
      ? ['hosted_checkout', 'arc_agreements']
      : ['hosted_checkout', 'polymarket_funding', 'marketplace_payments', 'arc_agreements', 'xstocks_agreements', 'swap_arc', 'swap_xlayer'],
  )
  if (value.some(item => typeof item !== 'string' || !allowed.has(clean(item, 40).toLowerCase() as DeveloperCapability))) throw Object.assign(new Error('Choose products supported for this project mode. Bridge is not available.'), {status:400})
  const capabilities = value.map(item => clean(item, 40).toLowerCase()).filter((item): item is DeveloperCapability => allowed.has(item as DeveloperCapability))
  return Array.from(new Set(capabilities)).slice(0, 7)
}

function statusCode(error: unknown) {
  return Number((error as Error & { status?: number })?.status) || 500
}

function commaSeparatedSet(value: string) {
  return new Set(value.split(',').map(item => item.trim().toLowerCase()).filter(Boolean))
}

function requireDeveloperAdmin(identity: VerifiedDeveloper, dependencies: Dependencies, req: Request, section: 'projects' | 'agreements' = 'projects', projectId?: string) {
  if (dependencies.operationsEnv) return authorizeOperations(identity, req, section, projectId, dependencies.operationsEnv() === process.env ? operationsRequestPolicy(req) : dependencies.operationsEnv())
  const emails = commaSeparatedSet(dependencies.adminEmails())
  const userIds = commaSeparatedSet(dependencies.adminUserIds())
  if (!emails.size && !userIds.size) throw Object.assign(new Error('Developer operations access is not configured.'), { status: 503 })
  if (!emails.has(identity.email.toLowerCase()) && !userIds.has(identity.userId.toLowerCase())) {
    throw Object.assign(new Error('Developer operations access is restricted.'), { status: 403 })
  }
}

export async function verifyDeveloperOperationsAdmin(req: Request) {
  return verifyOperationsSection(req, 'projects')
}

function projectRoutingComplete(project: DeveloperProject) {
  if (!project.allowedOrigins.length) return false
  if (project.settlementMode === 'usdc') {
    return Boolean(project.networks.length) && project.networks.every(network => validRecipient(project.recipients[network], network))
  }
  return Boolean(
    validRecipient(project.refundAddress)
    && project.bankVerifiedAt
    && project.bankAccountCipher
    && project.bankCode
    && project.bankName
    && project.bankAccountName,
  )
}

function appendOperation(
  project: DeveloperProject,
  operation: NonNullable<DeveloperProject['operations']>[number],
) {
  return [...(project.operations ?? []), operation]
}

const ARC_PILOT_MAX_USDC = 1_000_000_000n
const ARC_PILOT_MAX_DAILY_USDC = 10_000_000_000n
const ARC_PILOT_MAX_ACTIVE = 100
const ARC_PILOT_MAX_DURATION_SECONDS = 2_592_000

function pilotUsdc(value: unknown, name: string, maximum: bigint) {
  const normalized = clean(value, 40)
  if (!/^(?:0|[1-9]\d*)(?:\.\d{1,6})?$/.test(normalized)) {
    throw Object.assign(new Error(`${name} must be a positive USDC amount with at most 6 decimals.`), { status: 400 })
  }
  const [whole, fraction = ''] = normalized.split('.')
  const units = BigInt(whole) * 1_000_000n + BigInt(fraction.padEnd(6, '0'))
  if (units <= 0n || units > maximum) {
    throw Object.assign(new Error(`${name} is outside the private-pilot limit.`), { status: 400 })
  }
  return fraction ? `${BigInt(whole)}.${fraction.replace(/0+$/, '') || '0'}`.replace(/\.0$/, '') : BigInt(whole).toString()
}

function pilotInteger(value: unknown, name: string, minimum: number, maximum: number) {
  const parsed = Number(value)
  if (!Number.isInteger(parsed) || parsed < minimum || parsed > maximum) {
    throw Object.assign(new Error(`${name} must be from ${minimum} to ${maximum}.`), { status: 400 })
  }
  return parsed
}

function projectArcPilotReady(project: DeveloperProject) {
  const hasArcRecipient = project.networks.includes('arc') && validRecipient(project.recipients.arc)
  const hasLiveKey = project.keys.some(key => !key.revokedAt && (key.environment ?? (key.prefix.startsWith('hpl_test_') ? 'test' : 'live')) === 'live')
  return (projectCheckoutMode(project) === 'human' || projectCheckoutMode(project) === 'agentic')
    && project.settlementMode === 'usdc'
    && project.settlementStatus === 'ready'
    && !project.removal && project.operationalStatus !== 'suspended' && verificationAllowsLive(project.businessVerification)
    && Boolean(project.capabilities?.includes('arc_agreements'))
    && Boolean(project.webhookUrl && project.webhookSecretCipher)
    && Boolean(hasArcRecipient)
    && hasLiveKey
}

function adminProjectIndex(store: DeveloperStore | undefined) {
  const projects = Object.values(store?.projects ?? {}).sort((left, right) => right.updatedAt.localeCompare(left.updatedAt))
  return {
    ok: true as const,
    scope: 'admin' as const,
    projects: projects.map(project => projectPublic(project, true)),
    summary: {
      total: projects.length,
      active: projects.filter(project => project.settlementStatus === 'ready' && !project.removal && project.operationalStatus !== 'suspended' && productionVerificationAllows(project)).length,
      setupRequired: projects.filter(project => project.settlementStatus !== 'ready').length,
      suspended: projects.filter(project => project.operationalStatus === 'suspended').length,
    },
  }
}

export async function developerProfilesForOwner(ownerId:string,dependencies:Dependencies=defaults) {
    const [projects,profiles,account]=await Promise.all([dependencies.read(STORE_KEY),dependencies.read('hashpaylink:developer-business-profiles:v1'),dependencies.read('hashpaylink:developer-profiles:v1')])
    const owned=Object.values(projects?.projects??{}).filter(p=>p.ownerId===ownerId&&!p.businessPausedAt)
    const saved=Object.values(profiles?.businessProfiles??{}).filter(p=>p.ownerId===ownerId).map(({ownerId,...profile})=>profile)
    return builderProfilesForProjects(owned,saved).map(profile=>{
      if(profile.type==='individual')return profile.fullName||!account?.profiles?.[ownerId]?.name?profile:{...profile,fullName:account.profiles[ownerId].name}
      const apps=owned.filter(p=>!p.removal&&!p.businessPausedAt&&projectBuilderProfileId(p)===profile.id)
      const approved=apps.find(p=>p.businessVerification?.status==='approved'&&p.businessVerification.cipher)
      if(approved){
        try{
          const application=JSON.parse(openVerification(approved.businessVerification!.cipher!,dependencies.portalSecret()))
          if(validBuilderCountry(application.country)&&application.companyName&&(!profile.country||profile.country===application.country))
            return {...profile,name:application.companyName as string,country:application.country,needsSetup:false}
        }catch{ /* Keep the saved profile available if an older record cannot be read. */ }
      }
      return profile
    })
  }
export function createDeveloperProjectsHandler(dependencies: Dependencies = defaults) {
  async function personalResult(ownerId:string,projects:DeveloperProject[]){
    if(!dependencies.readIdentity||!projects.some(p=>p.accountType==='individual'))return undefined
    return dependencies.readIdentity(ownerId).catch(()=>null)
  }
  async function publicWithIdentity(project:DeveloperProject){
    const result=await personalResult(project.ownerId,[project])
    return projectPublic(result===undefined?project:{...project,personalKycVerified:result?.level==='basic'||result?.level==='advanced'})
  }
  const profilesForOwner=(id:string)=>developerProfilesForOwner(id,dependencies)
  async function ownedProfile(ownerId:string,id:unknown) {
    if(!validBuilderProfileId(id))throw Object.assign(Error('Choose a valid profile.'),{status:400})
    const profile=(await profilesForOwner(ownerId)).find(p=>p.id===id)
    if(!profile)throw Object.assign(Error('Profile not found for this account.'),{status:404})
    return profile
  }
  const sandboxHandler = createDeveloperSandboxHandler(dependencies.verify,{resolveProfile:async(owner,id)=>{await ownedProfile(owner,id);return id}})
  return async function developerProjectsHandler(req: Request, res: Response) {
    res.setHeader('Cache-Control', 'no-store')
    try {
      if (!dependencies.hasStore()) return res.status(503).json({ ok: false, error: 'Developer projects are temporarily unavailable.' })
      const secret = dependencies.portalSecret()
      if (secret.length < 32) return res.status(503).json({ ok: false, error: 'Developer project security is not configured.' })
      if(req.method==='GET'&&req.query?.resource==='logo'){
        const id=req.query.id
        if(typeof id!=='string'||!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(id))return res.status(404).end()
        const image=await dependencies.logos?.image(id)
        if(!image)return res.status(404).end()
        res.setHeader('X-Content-Type-Options','nosniff')
        res.setHeader('Content-Type','image/png')
        // Allow Pocket to sample public logo colours without credentials.
        const origin=req.headers?.origin
        if(origin==='https://app.hashpaylink.com'||origin==='capacitor://localhost')res.setHeader('Access-Control-Allow-Origin',origin)
        res.setHeader('Vary','Origin')
        res.setHeader('Cache-Control','public, max-age=3600')
        return res.send(Buffer.from(image,'base64'))
      }
      if (req.query?.resource === 'sandbox') return sandboxHandler(req,res)
      const identity = await dependencies.verify(req)

      if (req.method === 'GET') {
        const resource = clean(req.query?.resource, 30).toLowerCase()
        if (resource === 'receiving-wallets') return res.json({ok:true,wallets:await (dependencies.receivingWallets ?? developerReceivingWallets)(identity.userId)})
        if (resource === 'removal') return res.json(await (dependencies.removal??manageAppRemoval)({projectId:clean(req.query?.projectId,80),ownerId:identity.userId}))
        if (resource === 'profile') {
          const profiles = await dependencies.read('hashpaylink:developer-profiles:v1')
          const personal=(await profilesForOwner(identity.userId)).find(p=>p.id==='personal')
          return res.json({ok:true,profile:{name:personal?.fullName||'',...profiles?.profiles?.[identity.userId],email:identity.email}})
        }
        if (resource === 'institutions') {
          if (!dependencies.paycrestReady()) return res.status(503).json({ ok: false, error: 'Local settlement is temporarily unavailable.' })
          const currency = clean(req.query?.currency, 3).toUpperCase() || 'NGN'
          if (currency !== 'NGN' && currency !== 'UGX') return res.status(400).json({ok:false,error:'Choose NGN or UGX.'})
          const institutions = (await dependencies.listBanks(currency)).filter(item => currency !== 'UGX' || ugandaMobileMoneyProviders.includes(item.code as typeof ugandaMobileMoneyProviders[number]))
          return res.json({ ok: true, institutions })
        }
        const store = await dependencies.read(STORE_KEY)
        if (resource === 'team') return res.json({ok:true, projects:teamIndex(store,identity)})
        if (resource === 'team-payments') {
          const projectId = clean(req.query?.projectId, 80)
          const role = teamRole(store, projectId, identity.userId)
          const page = await listDeveloperPayments({projectId,throughSequence:store?.projects[projectId]?.dashboardArchive?.throughSequence, limit:50, cursor:clean(req.query?.cursor, 512) || undefined})
          if (teamRole(await dependencies.read(STORE_KEY), projectId, identity.userId) !== role) {
            return res.status(403).json({ok:false,error:'Your access changed. Refresh the page.'})
          }
          const payments = page.payments.map(row => ({
            createdAt:row.createdAt, status:row.status, recordId:row.recordId,
            ...(role === 'developer' ? {product:row.product} : {amount:row.amount, asset:row.asset}),
            ...(role === 'finance' ? {settlement:row.merchantSettlement} : {}),
          }))
          return res.json({ok:true,payments,nextCursor:page.nextCursor})
        }
        if (resource === 'businesses') return res.status(410).json({ok:false,error:'Business directory retired.'})
        if(resource==='marketplace-balances'){
          const project=findOwnedProject(store,clean(req.query?.projectId,80),identity.userId)
          if(!project)return res.status(404).json({ok:false,error:'Project not found.'})
          if(req.query?.environment&&req.query.environment!=='live')return res.status(400).json({ok:false,error:'Marketplace balances are live only.'})
          const sellerId=req.query?.sellerId
          if(sellerId!==undefined&&(typeof sellerId!=='string'||!/^[a-zA-Z0-9][a-zA-Z0-9:_.-]{1,159}$/.test(sellerId)))return res.status(400).json({ok:false,error:'Enter a valid seller reference.'})
          return res.json({ok:true,...marketplacePortalBalances(await (dependencies.marketplaceRead??(()=>readDurableJson<import('./marketplace/repository.js').MarketplaceStore>('hashpaylink:marketplace-accounting-foundation:v1')))(),project.id,sellerId as string|undefined,await (dependencies.marketplaceQuoteRead??(()=>readDurableJson<import('./marketplace/bank-quote-service.js').BankQuoteRequests>('hashpaylink:marketplace-bank-quotes:v1')))(),req.query?.earningsHistory==='1'?project.dashboardArchive?.paymentIds??[]:undefined)})
        }
        if (resource === 'activity' || resource === 'payments' || resource === 'payment-totals') {
          const projectId = clean(req.query?.projectId, 80)
          const project = findOwnedProject(store, projectId, identity.userId)
          if (!project) return res.status(404).json({ ok: false, error: 'Project not found.' })
          if(resource==='payment-totals'){
            if(req.query?.environment && req.query.environment!=='live')return res.status(400).json({ok:false,error:'Only live orders are counted.'})
            return res.json({ok:true,...await readPaymentTotals(project.id,project.capabilities?.includes('marketplace_payments')
              ? dependencies.marketplaceRead??(()=>readDurableJson<import('./marketplace/repository.js').MarketplaceStore>('hashpaylink:marketplace-accounting-foundation:v1'))
              : undefined,project.dashboardArchive)})
          }
          if(resource==='payments' && req.query?.environment && req.query.environment!=='live')return res.status(400).json({ok:false,error:'Payments are available in the live environment only.'})
          if(resource==='payments'){
            const {network,asset,status,since}=req.query??{}
            if([network,asset,status].some(v=>v!==undefined&&(typeof v!=='string'||!/^[a-z0-9_-]{1,32}$/i.test(v)))||
               (since!==undefined&&(typeof since!=='string'||!Number.isFinite(Date.parse(since)))))return res.status(400).json({ok:false,error:'Invalid payment filter.'})
            const page=await listDeveloperPayments({projectId:project.id,throughSequence:project.dashboardArchive?.throughSequence,cursor:req.query?.cursor?String(req.query.cursor):undefined,recordId:req.query?.recordId?String(req.query.recordId):undefined,limit:req.query?.limit?Number(req.query.limit):50})
            // Filter after verified status resolution. Continue with the raw cursor even on sparse pages.
            const payments=page.payments.filter(p=>
              (!network||network===p.network)&&(!asset||asset===p.asset)&&(!status||status===p.status)&&
              (!since||Date.parse(p.createdAt)>=Date.parse(String(since))))
            return res.json({ok:true,...page,payments})
          }
          const environment = req.query?.environment
          if (environment !== 'live' && environment !== 'test') return res.status(400).json({ ok: false, error: 'Choose live or test activity.' })
          const activity = await (dependencies.activity ?? listDeveloperActivity)({projectId:project.id,throughSequence:project.dashboardArchive?.throughSequence,environment,cursor: req.query?.cursor ? String(req.query.cursor) : undefined,recordId:req.query?.recordId ? String(req.query.recordId) : undefined,limit:req.query?.limit ? Number(req.query.limit) : 50})
          return res.json({ok:true,...activity})
        }
        if (resource === 'admin') {
          const scope = requireDeveloperAdmin(identity, dependencies, req)
          return res.json(adminProjectIndex(scope ? { projects: Object.fromEntries(Object.entries(store?.projects || {}).filter(([id]) => scope.projectIds.includes(id))) } : store))
        }
        const [profiles,logos]=await Promise.all([profilesForOwner(identity.userId),dependencies.logos?.list(identity.userId)??{} as Record<string,string>])
        const selected=req.query?.profileId
        if(selected!==undefined){if(!validBuilderProfileId(selected)||!profiles.some(p=>p.id===selected))return res.status(404).json({ok:false,error:'Profile not found for this account.'})}
        const projects = Object.values(store?.projects ?? {}).filter(project => project.ownerId === identity.userId && !project.businessPausedAt && project.removal?.status!=='deleted' && (selected===undefined||projectBuilderProfileId(project)===selected))
        const personal=profiles.find(p=>p.type==='individual')
        const identityCheck=await personalResult(identity.userId,projects)
        if(personal&&identityCheck?.level&&identityCheck.level!=='none'&&identityCheck.legalName)personal.fullName=identityCheck.legalName
        return res.json({ok:true,projects:projects.map(project=>{
          const verified=identityCheck?.level==='basic'||identityCheck?.level==='advanced'
          const record=project.accountType==='individual'&&dependencies.readIdentity?{...project,personalKycVerified:verified}:project
          return {...projectPublic(record),logoId:logos['app:'+project.id]}
        }),builderProfiles:profiles.map(p=>logos['profile:'+p.id]?{...p,logoId:logos['profile:'+p.id]}:p)})
      }

      if (req.method !== 'POST' && req.method !== 'PUT') return res.status(405).json({ ok: false, error: 'Method not allowed.' })
      const action = clean(req.body?.action, 40).toLowerCase()
      if (req.method === 'POST' && action.startsWith('team-')) {
        const updated = await dependencies.mutate(STORE_KEY, current => changeTeam(current, identity, req.body))
        return res.json({ok:true, projects:teamIndex(updated,identity)})
      }
      if (req.method === 'POST' && action === 'verify-bank-account') {
        const project = findOwnedProject(await dependencies.read(STORE_KEY), clean(req.body?.projectId, 80), identity.userId)
        if (!project || project.removal) return res.status(404).json({ok:false,error:'Project not found.'})
        const bankCode = clean(req.body?.bankCode, 80)
        const accountNumber = typeof req.body?.accountNumber === 'string' ? req.body.accountNumber : ''
        if (!bankCode || !/^\d{10}$/.test(accountNumber)) return res.status(400).json({ok:false,error:'Choose a bank and enter a 10-digit account number.'})
        if (!dependencies.paycrestReady()) return res.status(503).json({ok:false,error:'Bank verification is temporarily unavailable.'})
        const banks = await dependencies.listBanks('NGN')
        if (ugandaMobileMoneyProviders.includes(bankCode as typeof ugandaMobileMoneyProviders[number]) || !banks.some(bank => bank.code === bankCode)) return res.status(400).json({ok:false,error:'Choose a supported Nigerian bank.'})
        const accountName = clean(await dependencies.verifyBank({institution:bankCode,accountIdentifier:accountNumber,currency:'NGN'}),120)
        if (!accountName || accountName.toLowerCase() === 'ok') return res.status(503).json({ok:false,error:'The bank did not return an account name. Try again.'})
        return res.json({ok:true,accountName})
      }
      if(req.method==='POST'&&action==='remove-app') return res.json(await (dependencies.removal??manageAppRemoval)({projectId:clean(req.body?.projectId,80),ownerId:identity.userId,confirmName:req.body?.confirmName,remove:true}))
      if(req.method==='POST'&&action==='set-builder-country') {
        const profile=await ownedProfile(identity.userId,req.body?.profileId)
        const country=req.body?.country
        if(!validBuilderCountry(country))return res.status(400).json({ok:false,error:'Choose a valid country.'})
        if(profile.country&&profile.country!==country)return res.status(409).json({ok:false,error:'Contact support to change this profile country. Use a separate profile for a different legal business.'})
        const projects=await dependencies.read(STORE_KEY)
        for(const project of Object.values(projects?.projects??{}).filter(p=>p.ownerId===identity.userId&&projectBuilderProfileId(p)===profile.id&&!p.removal)){
          const record=project.businessVerification
          if(profile.type==='business'&&record?.cipher&&['submitted','approved'].includes(record.status)){
            const application=JSON.parse(openVerification(record.cipher,secret))
            if(application.country&&application.country!==country)return res.status(409).json({ok:false,error:'Choose the country on your submitted business verification. Contact support if it needs correction.'})
          }
        }
        const fullName=profile.type==='individual'?clean(req.body?.fullName||profile.fullName,100):undefined
        if(req.body?.fullName!==undefined&&(!fullName||fullName.length<2))return res.status(400).json({ok:false,error:'Enter your full name.'})
        const next={...profile,country,...(fullName?{fullName}:{})}
        const key=profile.id==='personal'?'personal:'+identity.userId:profile.id
        await dependencies.mutate('hashpaylink:developer-business-profiles:v1',current=>{
          const existing=current?.businessProfiles?.[key]
          if(existing?.country&&existing.country!==country)throw Object.assign(Error('Profile country changed. Reload before continuing.'),{status:409})
          return {projects:{},businessProfiles:{...current?.businessProfiles,[key]:{...next,ownerId:identity.userId}}}
        })
        await dependencies.mutate(STORE_KEY,current=>({projects:Object.fromEntries(Object.entries(current?.projects??{}).map(([id,p])=>[id,p.ownerId===identity.userId&&projectBuilderProfileId(p)===profile.id?{...p,profileCountry:country}:p]))}))
        return res.json({ok:true,builderProfile:next})
      }
      if(req.method==='POST'&&action==='setup-builder-profile') {
        const existing=await ownedProfile(identity.userId,req.body?.profileId)
        if(existing.type!=='business'||!existing.needsSetup)return res.status(409).json({ok:false,error:'This profile does not need setup.'})
        const name=typeof req.body?.name==='string'?req.body.name.trim().replace(/\s+/g,' '):''
        if(name.length<2||name.length>100)return res.status(400).json({ok:false,error:'Enter a business profile name between 2 and 100 characters.'})
        if(req.body?.country!==undefined&&!validBuilderCountry(req.body.country))return res.status(400).json({ok:false,error:'Choose a valid country.'})
        if(existing.country&&req.body?.country&&existing.country!==req.body.country)return res.status(409).json({ok:false,error:'Contact support to change this profile country.'})
        const submitted=Object.values((await dependencies.read(STORE_KEY))?.projects??{}).filter(p=>p.ownerId===identity.userId&&projectBuilderProfileId(p)===existing.id&&!p.removal)
        for(const project of submitted){const record=project.businessVerification;if(req.body?.country&&record?.cipher&&['submitted','approved'].includes(record.status)&&JSON.parse(openVerification(record.cipher,secret)).country!==req.body.country)return res.status(409).json({ok:false,error:'Use the registration country on your submitted business verification.'})}
        const profile:BuilderProfile={id:existing.id,name,type:'business',country:existing.country||req.body?.country,createdAt:dependencies.now().toISOString()}
        await dependencies.mutate('hashpaylink:developer-business-profiles:v1',current=>{
          const latest=current?.businessProfiles?.[profile.id]
          if(latest?.country&&profile.country&&latest.country!==profile.country)throw Object.assign(Error('Profile country changed. Reload before continuing.'),{status:409})
          return {projects:{},businessProfiles:{...current?.businessProfiles,[profile.id]:{...profile,country:latest?.country||profile.country,ownerId:identity.userId}}}
        })
        if(profile.country)await dependencies.mutate(STORE_KEY,current=>({projects:Object.fromEntries(Object.entries(current?.projects??{}).map(([id,p])=>[id,p.ownerId===identity.userId&&projectBuilderProfileId(p)===profile.id?{...p,profileCountry:profile.country}:p]))}))
        return res.json({ok:true,builderProfile:profile})
      }
      if(req.method==='POST'&&action==='create-builder-profile') {
        const name=typeof req.body?.name==='string'?req.body.name.trim().replace(/\s+/g,' '):''
        if(name.length<2||name.length>100)return res.status(400).json({ok:false,error:'Enter a business profile name between 2 and 100 characters.'})
        if(req.body?.country!==undefined&&!validBuilderCountry(req.body.country))return res.status(400).json({ok:false,error:'Choose a valid country.'})
        const profile:BuilderProfile={id:'business_'+randomUUID().replace(/-/g,''),name,type:'business',country:req.body?.country,createdAt:dependencies.now().toISOString()}
        await dependencies.mutate('hashpaylink:developer-business-profiles:v1',current=>{
          if(Object.values(current?.businessProfiles??{}).filter(p=>p.ownerId===identity.userId).length>=20)throw Object.assign(Error('Contact support before adding more business profiles.'),{status:409})
          return {projects:{},businessProfiles:{...current?.businessProfiles,[profile.id]:{...profile,ownerId:identity.userId}}}
        })
        return res.status(201).json({ok:true,builderProfile:profile})
      }
      if(req.method==='PUT'&&action==='update-logo'&&req.body?.scope==='profile'){
        const {builderProfileId,expectedLogoId,pixels}=req.body
        if(!dependencies.logos)return res.status(503).json({ok:false})
        if(typeof expectedLogoId!=='string'||!validBuilderProfileId(builderProfileId))return res.status(400).json({ok:false})
        const profile=await ownedProfile(identity.userId,builderProfileId)
        if(profile.needsSetup)return res.status(403).json({ok:false})
        const id=await dependencies.logos.change(identity.userId,'profile:'+profile.id,expectedLogoId,pixels===null?null:logoPixels(pixels))
        return res.json({ok:true,logoId:id})
      }
      if (req.method === 'PUT' && action === 'update-profile') {
        const name = clean(req.body?.name, 100)
        const role = clean(req.body?.role, 100)
        if (name.length < 2) return res.status(400).json({ok:false,error:'Enter your full name.'})
        const profile = {name,role,updatedAt:dependencies.now().toISOString()}
        await dependencies.mutate('hashpaylink:developer-profiles:v1', current => ({projects: {}, profiles:{...current?.profiles,[identity.userId]:profile}}))
        return res.json({ok:true,profile:{...profile,email:identity.email}})
      }

      if (req.method === 'POST' && action === 'admin-list') {
        const section = req.body?.section === 'agreements' ? 'agreements' : 'projects'
        const scope = requireDeveloperAdmin(identity, dependencies, req, section)
        const store = await dependencies.read(STORE_KEY)
        const selectedProjects = Object.entries(store?.projects || {}).filter(([id, project]) => (!scope || scope.projectIds.includes(id))
          && (section !== 'agreements' || project.capabilities?.includes('arc_agreements')))
        return res.json(adminProjectIndex({ projects: Object.fromEntries(selectedProjects) }))
      }

      if (req.method === 'POST' && action === 'create') {
        if (req.body?.accountType !== undefined && !['individual','business'].includes(req.body.accountType)) return res.status(400).json({ok:false,error:'Choose Individual or Business.'})
        const name = clean(req.body?.name, 100)
        const website = normalizedHttpsUrl(req.body?.website, false)
        const useCase = clean(req.body?.useCase, 800)
        const checkoutMode = requestedCheckoutMode(req.body?.checkoutMode)
        if (name.length < 2) return res.status(400).json({ ok: false, error: 'Enter your platform name.' })
        if (req.body?.website && !website) return res.status(400).json({ ok: false, error: 'Enter a valid HTTPS website.' })
        if (useCase && useCase.length < 20) return res.status(400).json({ ok: false, error: 'Briefly explain what customers will pay for.' })
        if (!checkoutMode) return res.status(400).json({ ok: false, error: 'Choose a valid checkout mode.' })
        if (checkoutMode !== 'human') return res.status(409).json({ ok: false, error: 'Agent payments are coming soon. Create a checkout project instead.' })
        if (Array.isArray(req.body?.capabilities) && req.body.capabilities.some((value: unknown) => !isSelectableDeveloperProduct(clean(value, 40).toLowerCase()))) return res.status(409).json({ ok: false, error: 'Choose Merchant or Marketplace.' })
        const capabilities = requestedCapabilities(req.body?.capabilities, checkoutMode)
        if (!capabilities.length) return res.status(400).json({ ok: false, error: 'Choose at least one API product.' })
        const selectedProfile=req.body?.builderProfileId===undefined?undefined:await ownedProfile(identity.userId,req.body.builderProfileId)
        if(selectedProfile&&req.body?.accountType!==undefined&&req.body.accountType!==selectedProfile.type)return res.status(400).json({ok:false,error:'The app type must match its selected profile.'})
        const now = dependencies.now().toISOString()
        const project: DeveloperProject = {
          verificationBeforeLive:dependencies.requireVerification?.() ?? false,
          profileCountry:selectedProfile?.country,
          builderProfileId: selectedProfile?.id,
          accountType: selectedProfile?.type ?? req.body?.accountType ?? 'business',
          businessVerification: verificationEmpty(dependencies.requireVerification?.() ?? false),
          id: dependencies.createProjectId(), ownerId: identity.userId, ownerEmail: identity.email,
          name, website, brandImageUrl: '', useCase, checkoutMode, capabilities, productSettingsVersion: 2, settlementMode: 'usdc', settlementStatus: 'review_required',
          networks: developerProductNetworks(checkoutMode, capabilities).slice(0,1), defaultNetwork: developerProductNetworks(checkoutMode, capabilities)[0] ?? 'arc', recipients: {}, refundAddress: '',
          allowedOrigins: website ? [new URL(website).origin] : [], webhookUrl: '', webhookSecretCipher: '',
          bankCode: '', bankName: '', bankAccountName: '', bankAccountLast4: '', bankAccountCipher: '', bankVerifiedAt: undefined,
          arcAgreementPilot: {
            status: 'draft_only', maxAgreementUsdc: '1', dailyVolumeUsdc: '1', maxActiveAgreements: 1,
            maxDurationSeconds: 604_800, updatedAt: now, updatedBy: identity.email || identity.userId,
          },
          operationalStatus: 'active', keys: [], operations: [], webhookDeliveries: [], createdAt: now, updatedAt: now,
        }
        await dependencies.mutate(STORE_KEY, current => ({ projects: { ...(current?.projects ?? {}), [project.id]: project } }))
        return res.status(201).json({ ok: true, project: await publicWithIdentity(project) })
      }

      const projectId = clean(req.body?.projectId, 80)
      const currentStore = await dependencies.read(STORE_KEY)

      if(currentStore?.projects?.[projectId]?.removal && !['verification-read','verification-download','admin-verification-read','admin-verification-download'].includes(action)) {
        if(action.startsWith('admin-')) requireDeveloperAdmin(identity,dependencies,req)
        else if(currentStore.projects[projectId].ownerId!==identity.userId)return res.status(404).json({ok:false,error:'App not found.'})
        return res.status(409).json({ok:false,error:'This app is closed. Its payment records remain available.'})
      }

      if (req.method === 'POST' && ['admin-profile-options','admin-change-profile'].includes(action)) {
        requireDeveloperAdmin(identity,dependencies,req,'projects',projectId)
        const project=currentStore?.projects?.[projectId]
        if(!project)return res.status(404).json({ok:false,error:'App not found.'})
        const profiles=await profilesForOwner(project.ownerId)
        const currentType=project.accountType??'business'
        const targets=profiles.filter(p=>p.type!==currentType)
        if(action==='admin-profile-options')return res.json({ok:true,updatedAt:project.updatedAt,currentProfileId:projectBuilderProfileId(project),profiles:targets.map(p=>({...p,ready:builderProfileReady(p)}))})
        const target=targets.find(p=>p.id===req.body?.targetProfileId)
        if(!target||!builderProfileReady(target))return res.status(400).json({ok:false,error:'Choose a complete profile of the other type belonging to this app owner. The builder must save its name and country first.'})
        const reason=clean(req.body?.reason,500)
        if(reason.length<12||req.body?.confirmPause!==true)return res.status(400).json({ok:false,error:'Record the builder request and confirm that new payments will be paused for review.'})
        const now=dependencies.now().toISOString(),actor=identity.email||identity.userId
        let updated:DeveloperProject|undefined
        await dependencies.mutate(STORE_KEY,current=>{
          const latest=current?.projects?.[projectId]
          if(!latest||latest.ownerId!==project.ownerId||latest.removal||latest.updatedAt!==req.body?.expectedUpdatedAt||projectBuilderProfileId(latest)!==projectBuilderProfileId(project))throw Object.assign(Error('This app changed. Reload the profile options before continuing.'),{status:409})
          // One atomic app move. Profile records, other apps, keys, orders and receipts are untouched.
          updated={...latest,builderProfileId:target.id,accountType:target.type,profileCountry:target.country,
            personalKycVerified:false,businessVerification:{...verificationEmpty(latest.businessVerification?.required),revision:(latest.businessVerification?.revision??0)+1,history:[{action:'profile_type_changed',actor,at:now,revision:(latest.businessVerification?.revision??0)+1,note:reason}]},
            profileChanges:[...(latest.profileChanges??[]),{at:now,actor,reason,fromProfileId:projectBuilderProfileId(latest),toProfileId:target.id,accountType:latest.accountType??'business',country:latest.profileCountry,verification:latest.businessVerification,personalKycVerified:latest.personalKycVerified}],
            operationalStatus:'suspended',suspendedAt:now,suspendedBy:actor,suspensionReason:'Profile type changed; review identity and receiving setup before reactivation.'+(latest.suspensionReason?' Previous restriction: '+latest.suspensionReason:''),
            settlementStatus:'review_required',bankVerifiedAt:undefined,
            directoryProfile:latest.directoryProfile?{...latest.directoryProfile,enabled:false}:undefined,
            arcAgreementPilot:latest.arcAgreementPilot?{...latest.arcAgreementPilot,status:'disabled',disabledAt:now,disabledBy:actor,reason:'Profile type changed',updatedAt:now,updatedBy:actor}:undefined,
            operations:appendOperation(latest,{id:'op_'+randomUUID(),action:'profile_type_changed',actor,reason,createdAt:now,details:{from:projectBuilderProfileId(latest),to:target.id,type:target.type,country:target.country!}}),updatedAt:now}
          return {...current,projects:{...current?.projects,[projectId]:updated}}
        })
        return res.json({ok:true,project:projectPublic(updated!,true)})
      }

      if (req.method === 'POST' && (action.startsWith('verification-') || action.startsWith('admin-verification-'))) {
        const project=currentStore?.projects?.[projectId]
        const reviewer=action.startsWith('admin-')
        if(!project || (!reviewer && project.ownerId!==identity.userId))return res.status(404).json({ok:false,error:'App not found.'})
        if(reviewer){
          requireDeveloperAdmin(identity,dependencies,req,'projects',projectId)
          if(dependencies.operationsEnv){const env=dependencies.operationsEnv()===process.env?operationsRequestPolicy(req):dependencies.operationsEnv();const policy=operationsPolicy(env),workspace=requestedWorkspace(req)
            if(!isOperationsFounder(identity,policy)&&!policy.grants.some(g=>g.email.toLowerCase()===identity.email.toLowerCase()&&g.workspaceId===workspace&&g.roles?.includes('compliance')))return res.status(403).json({ok:false,error:'Only compliance reviewers can access business documents.'})
          }
        }
        const verification=project.businessVerification??verificationEmpty()
        const now=dependencies.now().toISOString(),actor=identity.userId
        const docs=dependencies.documents??{write:storeBusinessDocument,read:readBusinessDocument,remove:deleteBusinessDocument}
        let submittedCountry:string|undefined
        const change=async (update:(value:VerificationRecord)=>VerificationRecord)=>{
          const result=await dependencies.mutate(STORE_KEY,current=>{const latest=current?.projects?.[projectId];if(!latest||latest.ownerId!==project.ownerId)throw Object.assign(Error('App not found.'),{status:404})
            if(submittedCountry&&latest.capabilities?.includes('marketplace_payments')!==project.capabilities?.includes('marketplace_payments'))
              throw Object.assign(Error('App services changed. Reopen verification to review the current agreement.'),{status:409})
            return {projects:{...current?.projects,[projectId]:{...latest,...(submittedCountry?{profileCountry:submittedCountry}:{}),businessVerification:update(latest.businessVerification??verificationEmpty()),updatedAt:now}}}})
          return result.projects[projectId].businessVerification!
        }
        if(action.endsWith('-read')){
          if(reviewer)await change(v=>({...v,history:[...v.history,{action:'application_viewed',actor,at:now,revision:v.revision}]}))
          const accepted=verification.history.slice().reverse().find(item=>item.action==='submitted')?.agreement
          return res.json({ok:true,acceptedAgreement:accepted?openVerification(accepted.sealedText,secret):undefined,verification:publicVerification(verification),application:verification.cipher?JSON.parse(openVerification(verification.cipher,secret)):null,...(reviewer?{history:verification.history,paymentAccess:{operationalStatus:project.operationalStatus||'active',suspensionReason:project.suspensionReason,suspendedAt:project.suspendedAt,suspendedBy:project.suspendedBy,operations:(project.operations||[]).filter(o=>o.action==='suspended'||o.action==='reactivated').slice(-50)}}: {})})
        }
        if(action.endsWith('-download')){
          const document=verification.documents.find(d=>d.id===req.body?.documentId)
          if(!document)return res.status(404).json({ok:false,error:'Document not found.'})
          const bytes=await docs.read(projectId,document,secret)
          await change(v=>({...v,history:[...v.history,{action:'document_downloaded',actor,at:now,revision:v.revision,note:document.id}]}))
          res.setHeader('Content-Type','application/octet-stream');res.setHeader('Content-Disposition','attachment; filename="'+document.name+'"');res.setHeader('X-Content-Type-Options','nosniff');res.setHeader('Content-Security-Policy',"sandbox; default-src 'none'")
          return res.send(bytes)
        }
        if(action==='verification-upload'){
          assertVerificationEditable(verification,req.body?.revision)
          const document=inspectBusinessDocument(req.body?.bytes,req.body?.filename,req.body?.slot,now)
          if(verification.documents.length>=29&&!verification.documents.some(d=>d.slot===document.slot))return res.status(400).json({ok:false,error:'The document limit has been reached.'})
          await docs.write(projectId,document,req.body.bytes,secret)
          let next:VerificationRecord
          try{next=await change(v=>{assertVerificationEditable(v,req.body.revision);return {...v,status:'draft',revision:v.revision+1,documents:[...v.documents.filter(d=>d.slot!==document.slot),document],history:[...v.history,{action:'document_uploaded',actor,at:now,revision:v.revision+1,note:document.id}]}})}
          catch(error){await docs.remove(projectId,document.id).catch(()=>{});throw error}
          const previous=verification.documents.find(d=>d.slot===document.slot)
          if(previous)await docs.remove(projectId,previous.id).catch(()=>{})
          return res.json({ok:true,verification:publicVerification(next)})
        }
        if(action==='verification-request-change'){
          const area=req.body?.area
          if(!areas.some(item=>item===area))return res.status(400).json({ok:false,error:'Choose the details to update.'})
          const next=await change(v=>{
            if(!['approved','submitted'].includes(v.status)||v.changeRequest||v.revision!==req.body?.revision)
              throw Object.assign(Error('This verification has changed. Refresh to see its status.'),{status:409})
            return {...v,feedback:undefined,changeRequest:{area,requestedAt:now},revision:v.revision+1,
              history:[...v.history,{action:'owner_requested_change',actor,at:now,revision:v.revision+1,note:area}]}
          })
          return res.json({ok:true,verification:publicVerification(next)})
        }
        if(action==='verification-save' || action==='verification-submit'){
          const application=normalizeBusinessApplication(req.body?.application)
          const submitting=action==='verification-submit'
          const marketplace=project.capabilities?.includes('marketplace_payments')===true
          const text=businessAgreement(application.companyName,marketplace)
          if(submitting && (req.body?.agreement?.accepted!==true || req.body.agreement.version!==agreementVersion || req.body.agreement.text!==text))
            return res.status(400).json({ok:false,error:'Review and accept the current business agreement before submitting.'})
          if(!submitting)application.attested=false
          const profile=await ownedProfile(identity.userId,projectBuilderProfileId(project))
          if(profile.country&&application.country!==profile.country)return res.status(409).json({ok:false,error:'Business verification must use the registration country set on this profile.'})
          if(action==='verification-submit'){
            if(!validBuilderCountry(application.country))return res.status(400).json({ok:false,error:'Choose a valid registration country.'})
            submittedCountry=application.country
          }
          const removedDocuments:typeof verification.documents=[]
          const next=await change(v=>{assertVerificationEditable(v,req.body?.revision);const documents=v.documents.filter(d=>!d.slot.startsWith('owner-')||application.owners.some(o=>d.slot==='owner-id:'+o.id||d.slot==='owner-address:'+o.id));removedDocuments.push(...v.documents.filter(d=>!documents.includes(d)));if(submitting)validateBusinessSubmission(application,documents,dependencies.now())
            const agreement=submitting?{projectId,version:agreementVersion,sealedText:sealVerification(text,secret),scope:marketplace?'marketplace':'merchant',
              digest:createHash('sha256').update(text).digest('hex'),
              submissionDigest:createHash('sha256').update(JSON.stringify({application,documents})).digest('hex')}:undefined
            return {...v,documents,cipher:sealVerification(JSON.stringify(application),secret),status:action==='verification-submit'?'submitted':'draft',revision:v.revision+1,correctionArea:submitting?undefined:v.correctionArea,feedback:submitting?undefined:v.feedback,submittedAt:action==='verification-submit'?now:undefined,history:[...v.history,{action:submitting?'submitted':'draft_saved',actor,at:now,revision:v.revision+1,agreement}]}})
          for(const document of removedDocuments)await docs.remove(projectId,document.id).catch(()=>{})
          return res.json({ok:true,verification:publicVerification(next)})
        }
        if(action==='admin-verification-review'&&req.body?.decision==='decline_change'){
          const feedback=clean(req.body?.feedback,2000)
          if(feedback.length<10)return res.status(400).json({ok:false,error:'Explain why the requested change cannot be made.'})
          const next=await change(v=>{
            if(!v.changeRequest||v.revision!==req.body?.revision||!['submitted','approved'].includes(v.status))
              throw Object.assign(Error('Refresh this application before continuing.'),{status:409})
            return {...v,changeRequest:undefined,revision:v.revision+1,feedback,history:[...v.history,{action:'change_declined',actor,at:now,revision:v.revision+1,note:feedback}]}
          })
          return res.json({ok:true,verification:publicVerification(next),history:next.history})
        }
        if(action==='admin-verification-review'){
          const decision=req.body?.decision,feedback=clean(req.body?.feedback,2000),smileReference=clean(req.body?.smileReference,200)
          if(!['approved','changes_requested','rejected'].includes(decision))return res.status(400).json({ok:false,error:'Choose a review decision.'})
          if(decision==='approved'&&(!smileReference||req.body?.checksComplete!==true))return res.status(400).json({ok:false,error:'Record the Smile check reference and confirm the review checks.'})
          if(decision!=='approved'&&feedback.length<10)return res.status(400).json({ok:false,error:'Explain what the applicant needs to address.'})
          const next=await change(v=>{if((v.status!=='submitted'&&!(v.status==='approved'&&decision==='changes_requested'))||v.revision!==req.body?.revision)throw Object.assign(Error('This submission changed. Reload before reviewing.'),{status:409});return {...v,changeRequest:undefined,correctionArea:decision==='changes_requested'?(areas.find(a=>a===req.body?.correctionArea)??v.changeRequest?.area):undefined,status:decision,required:decision==='changes_requested'?v.required:true,revision:v.revision+1,feedback,reviewedAt:now,history:[...v.history,{action:decision,actor,at:now,revision:v.revision+1,note:feedback,smileReference}]}})
          return res.json({ok:true,verification:publicVerification(next),history:next.history})
        }
        return res.status(400).json({ok:false,error:'Unknown verification action.'})
      }

      if (req.method === 'POST' && ['admin-arc-pilot-approve', 'admin-arc-pilot-disable'].includes(action)) {
        requireDeveloperAdmin(identity, dependencies, req, 'agreements', projectId)
        const currentProject = currentStore?.projects?.[projectId]
        if (!currentProject) return res.status(404).json({ ok: false, error: 'Developer project not found.' })
        const approving = action === 'admin-arc-pilot-approve'
        const reason = clean(req.body?.reason, 300)
        if (approving && !projectArcPilotReady(currentProject)) {
          return res.status(409).json({ ok: false, error: 'Arc pilot approval requires a ready USDC project with Arc routing, an active live key, and a signed webhook.' })
        }
        if (!approving && reason.length < 8) {
          return res.status(400).json({ ok: false, error: 'Add a clear reason for disabling Arc Agreement activation.' })
        }
        const createdAt = dependencies.now().toISOString()
        const actor = identity.email || identity.userId
        const limits = approving ? {
          maxAgreementUsdc: pilotUsdc(req.body?.maxAgreementUsdc, 'Maximum agreement amount', ARC_PILOT_MAX_USDC),
          dailyVolumeUsdc: pilotUsdc(req.body?.dailyVolumeUsdc, 'Daily volume', ARC_PILOT_MAX_DAILY_USDC),
          maxActiveAgreements: pilotInteger(req.body?.maxActiveAgreements, 'Active agreements', 1, ARC_PILOT_MAX_ACTIVE),
          maxDurationSeconds: pilotInteger(req.body?.maxDurationSeconds, 'Agreement duration', 3_600, ARC_PILOT_MAX_DURATION_SECONDS),
        } : {
          maxAgreementUsdc: currentProject.arcAgreementPilot?.maxAgreementUsdc ?? '1',
          dailyVolumeUsdc: currentProject.arcAgreementPilot?.dailyVolumeUsdc ?? '1',
          maxActiveAgreements: currentProject.arcAgreementPilot?.maxActiveAgreements ?? 1,
          maxDurationSeconds: currentProject.arcAgreementPilot?.maxDurationSeconds ?? 604_800,
        }
        if (approving) {
          const toUnits = (value: string) => {
            const [whole, fraction = ''] = value.split('.')
            return BigInt(whole) * 1_000_000n + BigInt(fraction.padEnd(6, '0'))
          }
          const amountUnits = toUnits(limits.maxAgreementUsdc)
          const dailyUnits = toUnits(limits.dailyVolumeUsdc)
          if (dailyUnits < amountUnits) {
            return res.status(400).json({ ok: false, error: 'Daily volume must be at least the maximum agreement amount.' })
          }
        }
        let updated: DeveloperProject | undefined
        await dependencies.mutate(STORE_KEY, current => {
          const latest = current?.projects?.[projectId]
          if (!latest) throw Object.assign(new Error('Developer project not found.'), { status: 404 })
          if (approving && !projectArcPilotReady(latest)) {
            throw Object.assign(new Error('Arc pilot approval requires a ready USDC project with Arc routing, an active live key, and a signed webhook.'), { status: 409 })
          }
          const pilot: ArcAgreementPilotPolicy = {
            status: approving ? 'approved' : 'disabled',
            ...limits,
            updatedAt: createdAt,
            updatedBy: actor,
            ...(approving ? { approvedAt: createdAt, approvedBy: actor } : { disabledAt: createdAt, disabledBy: actor, reason }),
          }
          updated = {
            ...latest,
            arcAgreementPilot: pilot,
            operations: appendOperation(latest, {
              id: `op_${randomUUID().replace(/-/g, '').slice(0, 18)}`,
              action: approving ? 'arc_pilot_approved' : 'arc_pilot_disabled',
              actor,
              ...(reason ? { reason } : {}),
              details: {
                status: pilot.status,
                maxAgreementUsdc: pilot.maxAgreementUsdc,
                dailyVolumeUsdc: pilot.dailyVolumeUsdc,
                maxActiveAgreements: pilot.maxActiveAgreements,
                maxDurationSeconds: pilot.maxDurationSeconds,
              },
              createdAt,
            }),
            updatedAt: createdAt,
          }
          return { projects: { ...(current?.projects ?? {}), [projectId]: updated } }
        })
        if (!updated) throw new Error('Arc pilot policy could not be stored.')
        return res.json({ ok: true, project: projectPublic(updated, true) })
      }

      if (req.method === 'POST' && ['admin-activate', 'admin-suspend', 'admin-reactivate'].includes(action)) {
        requireDeveloperAdmin(identity, dependencies, req, 'projects', projectId)
        const currentProject = currentStore?.projects?.[projectId]
        if (!currentProject) return res.status(404).json({ ok: false, error: 'Developer project not found.' })
        const reason = clean(req.body?.reason, 300)
        if (action === 'admin-suspend' && reason.length < 8) {
          return res.status(400).json({ ok: false, error: 'Add a clear suspension reason.' })
        }
        if (action === 'admin-activate' && !projectRoutingComplete(currentProject)) {
          return res.status(409).json({ ok: false, error: 'The project cannot be activated until its settlement routing is complete.' })
        }
        const createdAt = dependencies.now().toISOString()
        const actor = identity.email || identity.userId
        let updated: DeveloperProject | undefined
        await dependencies.mutate(STORE_KEY, current => {
          const latest = current?.projects?.[projectId]
          if (!latest) throw Object.assign(new Error('Developer project not found.'), { status: 404 })
          if (action === 'admin-activate' && !projectRoutingComplete(latest)) {
            throw Object.assign(new Error('The project cannot be activated until its settlement routing is complete.'), { status: 409 })
          }
          const operationAction = action === 'admin-suspend' ? 'suspended' : action === 'admin-reactivate' ? 'reactivated' : 'activated'
          updated = {
            ...latest,
            settlementStatus: action === 'admin-activate' ? 'ready' : latest.settlementStatus,
            operationalStatus: action === 'admin-suspend' ? 'suspended' : 'active',
            suspendedAt: action === 'admin-suspend' ? createdAt : undefined,
            suspendedBy: action === 'admin-suspend' ? actor : undefined,
            suspensionReason: action === 'admin-suspend' ? reason : undefined,
            operations: appendOperation(latest, {
              id: `op_${randomUUID().replace(/-/g, '').slice(0, 18)}`,
              action: operationAction,
              actor,
              ...(reason ? { reason } : {}),
              createdAt,
            }),
            updatedAt: createdAt,
          }
          return { projects: { ...(current?.projects ?? {}), [projectId]: updated } }
        })
        if (!updated) throw new Error('Developer project operation could not be stored.')
        return res.json({ ok: true, project: projectPublic(updated, true) })
      }

      const currentProject = findOwnedProject(currentStore, projectId, identity.userId)
      if(currentProject && req.body?.builderProfileId!==undefined && req.body.builderProfileId!==projectBuilderProfileId(currentProject))return res.status(409).json({ok:false,error:'This app belongs to a different profile. Reload it in its original profile.'})
      if (!currentProject) return res.status(404).json({ ok: false, error: 'Developer project not found.' })

      if (req.method === 'POST' && action === 'directory-profile') return res.status(410).json({ok:false,error:'Business directory retired.'})

      if(req.method==='PUT'&&action==='update-logo'){
        const {scope,builderProfileId,expectedLogoId,pixels}=req.body
        if(!dependencies.logos)return res.status(503).json({ok:false})
        if(scope!=='app'||typeof expectedLogoId!=='string'||!validBuilderProfileId(builderProfileId))return res.status(400).json({ok:false})
        const profile=await ownedProfile(identity.userId,builderProfileId)
        if(profile.needsSetup||currentProject.businessPausedAt||currentProject.operationalStatus==='suspended')return res.status(403).json({ok:false})
        const id=await dependencies.logos.change(identity.userId,'app:'+currentProject.id,expectedLogoId,pixels===null?null:logoPixels(pixels))
        return res.json({ok:true,logoId:id})
      }
      if(req.method==='PUT' && action==='update-app-details'){
        const {builderProfileId,expectedUpdatedAt,name,supportEmail}=req.body
        if(typeof builderProfileId!=='string'||!builderProfileId||typeof expectedUpdatedAt!=='string'||!expectedUpdatedAt||
          typeof name!=='string'||name.trim().length<2||name.length>100||/[\u0000-\u001f\u007f]/.test(name)||typeof supportEmail!=='string')
          return res.status(400).json({ok:false,error:'Check the app name and support email.'})
        const store=await dependencies.mutate(STORE_KEY,current=>{
          const latest=findOwnedProject(current,projectId,identity.userId)
          if(!latest||latest.removal||latest.businessPausedAt||latest.operationalStatus==='suspended')throw Object.assign(Error('App unavailable.'),{status:403})
          if(projectBuilderProfileId(latest)!==builderProfileId||latest.updatedAt!==expectedUpdatedAt)throw Object.assign(Error('Refresh the app before saving.'),{status:409})
          const updatedAt=new Date(Math.max(dependencies.now().getTime(),Date.parse(latest.updatedAt)+1)).toISOString()
          let normalized:ReceiptEmailSettings
          try{
            normalized=normalizeReceiptEmailSettings({supportEmail,timeZone:latest.receiptEmails?.timeZone},latest.receiptEmails,updatedAt,identity.userId)
          }catch{throw Object.assign(Error('Check the receipt contact details.'),{status:400})}
          const receiptEmails={...defaultReceiptEmailSettings,...latest.receiptEmails,enabled:true,supportEmail:normalized.supportEmail}
          const next={...latest,name:name.trim(),receiptEmails,updatedAt}
          return {projects:{...current?.projects,[projectId]:next}}
        })
        const saved=store.projects[projectId]
        return res.json({ok:true,project:{id:projectId,builderProfileId,name:saved.name,supportEmail:saved.receiptEmails?.supportEmail,updatedAt:saved.updatedAt}})
      }

      if (req.method === 'PUT' && action === 'configure') {
        const name = clean(req.body?.name, 100)
        const website = normalizedHttpsUrl(req.body?.website, false)
        const requestedBrandImageUrl = clean(req.body?.brandImageUrl, 400)
        const brandImageUrl = website ? normalizedBrandImageUrl(requestedBrandImageUrl, website) : ''
        const useCase = clean(req.body?.useCase, 800)
        const currentCheckoutMode = projectCheckoutMode(currentProject)
        const requestedMode = req.body?.checkoutMode === undefined ? currentCheckoutMode : requestedCheckoutMode(req.body.checkoutMode)
        if (!requestedMode) return res.status(400).json({ ok: false, error: 'Choose a valid checkout mode.' })
        if (requestedMode !== currentCheckoutMode) return res.status(409).json({ ok: false, error: 'Project checkout mode is immutable. Create a separate project for the other payment path.' })
        if (currentCheckoutMode === 'agentic' && Array.isArray(req.body?.capabilities) && req.body.capabilities.some((capability: unknown) => clean(capability, 40).toLowerCase() === 'polymarket_funding')) {
          return res.status(400).json({ ok: false, error: 'Agentic x402 projects cannot enable human funding products.' })
        }
        const capabilities: DeveloperCapability[] = req.body?.capabilities === undefined
          ? effectiveProductCapabilities(currentProject)
          : requestedCapabilities(req.body.capabilities, currentCheckoutMode)
        const existingCapabilities = effectiveProductCapabilities(currentProject)
        if (capabilities.some(capability => !isSelectableDeveloperProduct(capability) && !existingCapabilities.includes(capability))) return res.status(409).json({ ok: false, error: 'This product is not open for new integrations.' })
        const routingRequired = needsSettlementRouting(capabilities)
        let celoCheckout=currentProject.celoCheckout
        if(req.body?.celoCheckout!==undefined){
          const requested=req.body.celoCheckout
          if(requested===null)celoCheckout=undefined
          else if(!requested||typeof requested.recipient!=='string'||!isAddress(requested.recipient)||Object.keys(requested).some(k=>k!=='recipient'))return res.status(400).json({ok:false,error:'Choose your Pocket receiving wallet on Celo.'})
          else if(requested.recipient.toLowerCase()!==currentProject.celoCheckout?.recipient.toLowerCase()){
            const wallets=await (dependencies.receivingWallets??developerReceivingWallets)(identity.userId)
            if(!wallets.celo||wallets.celo.toLowerCase()!==requested.recipient.toLowerCase())return res.status(409).json({ok:false,error:'Open your Celo wallet in Pocket before enabling cNGN.'})
            celoCheckout={recipient:wallets.celo}
          }
        }
        if(celoCheckout&&(currentCheckoutMode!=='human'||!capabilities.includes('hosted_checkout')))return res.status(400).json({ok:false,error:'cNGN acceptance requires hosted checkout.'})
        let bscCheckout:BscCheckoutConfig|undefined
        try { bscCheckout=normalizeBscCheckoutConfig(req.body?.bscCheckout===undefined?currentProject.bscCheckout:req.body.bscCheckout) } catch(error){return res.status(400).json({ok:false,error:(error as Error).message})}
        let xlayerCheckout: XLayerCheckoutConfig | undefined
        try { xlayerCheckout = normalizeXLayerCheckoutConfig(req.body?.xlayerCheckout === undefined ? currentXLayerCheckoutConfig(currentProject.xlayerCheckout) : req.body.xlayerCheckout) }
        catch (error) { return res.status(400).json({ ok: false, error: (error as Error).message }) }
        if (xlayerCheckout && (currentCheckoutMode !== 'human' || !capabilities.includes('hosted_checkout'))) return res.status(400).json({ ok: false, error: 'X Layer asset acceptance requires human Checkout.' })
        const settlementMode = (routingRequired ? clean(req.body?.settlementMode, 10) : 'usdc') as SettlementMode
        if (settlementMode === 'ugx' && currentProject.settlementMode !== 'ugx') return res.status(403).json({ok:false,error:'Uganda mobile money settlement is coming soon. Choose stablecoins or Nigeria bank settlement.'})
        if(bscCheckout&&(currentCheckoutMode!=='human'||!capabilities.includes('hosted_checkout')))return res.status(400).json({ok:false,error:'BNB Chain acceptance requires human Checkout.'})
        let receiptEmails:ReceiptEmailSettings
        try{receiptEmails=normalizeReceiptEmailSettings(req.body?.receiptEmails,currentProject.receiptEmails,dependencies.now().toISOString(),identity.userId)}catch(error){return res.status(400).json({ok:false,error:(error as Error).message})}
        const requestedPaymentNetworks = requestedNetworks(req.body?.networks)
        const networks = !routingRequired ? [] : requestedPaymentNetworks
        const defaultNetwork = !routingRequired ? 'arc' : clean(req.body?.defaultNetwork, 20) as DeveloperNetwork
        let acceptedAssets:CheckoutAcceptance
        try{acceptedAssets=normalizeCheckoutAcceptance(req.body?.acceptedAssets ?? currentProject.acceptedAssets,networks)}catch(error){return res.status(400).json({ok:false,error:(error as Error).message})}
        const checkoutDefaultNetwork = req.body?.checkoutDefaultNetwork === 'xlayer' ? 'xlayer' as const : req.body?.checkoutDefaultNetwork==='bsc'?'bsc' as const:undefined
        if(checkoutDefaultNetwork==='bsc'&&!bscCheckout)return res.status(400).json({ok:false,error:'Enable BNB Chain acceptance before making it the default.'})
        if(checkoutDefaultNetwork==='xlayer' && !xlayerCheckout) return res.status(400).json({ok:false,error:'Enable X Layer acceptance before making it the default.'})
        const recipients = Object.fromEntries(NETWORKS.flatMap(network => {
          const recipient = validRecipient(req.body?.recipients?.[network], network)
          return recipient ? [[network, recipient]] : []
        })) as Partial<Record<DeveloperNetwork, string>>
        const allowedOrigins: string[] = Array.isArray(req.body?.allowedOrigins)
          ? Array.from(new Set<string>(req.body.allowedOrigins.map((item: unknown) => normalizedOrigin(item)).filter((item: string) => Boolean(item)))).slice(0, 10)
          : []
        const webhookUrl = normalizedWebhookUrl(req.body?.webhookUrl)
        const refundAddress = validRecipient(req.body?.refundAddress)
        const bankCode = isLocalSettlement(settlementMode) ? clean(req.body?.bankCode, 40) : ''
        const bankName = isLocalSettlement(settlementMode) ? clean(req.body?.bankName, 100) : ''
        const bankAccountName = isLocalSettlement(settlementMode) ? clean(req.body?.bankAccountName, 120) : ''
        const currency = settlementMode === 'ugx' ? 'UGX' : 'NGN'
        const rawAccount = clean(req.body?.bankAccountNumber, 30)
        const bankAccountNumber = isLocalSettlement(settlementMode) ? normalizePayoutAccount(rawAccount, currency) : ''
        if (isLocalSettlement(settlementMode) && rawAccount && !bankAccountNumber) return res.status(400).json({ok:false,error:currency === 'UGX' ? 'Enter a valid Uganda mobile money number.' : 'Enter a valid 10-digit Nigerian account number.'})
        if (name.length < 2 || !website || useCase.length < 20) return res.status(400).json({ ok: false, error: 'Complete the platform details.' })
        if (requestedBrandImageUrl && !brandImageUrl) return res.status(400).json({ ok: false, error: 'Checkout brand marks must be PNG, WebP, or JPG files hosted on the project website origin.' })
        if (!capabilities.length) return res.status(400).json({ ok: false, error: 'Choose at least one API product.' })
        if (currentCheckoutMode === 'agentic' && settlementMode !== 'usdc') return res.status(400).json({ ok: false, error: 'Agentic x402 projects support USDC settlement only.' })
        if (currentCheckoutMode === 'agentic' && capabilities.includes('polymarket_funding')) return res.status(400).json({ ok: false, error: 'Agentic x402 projects cannot enable human funding products.' })
        if (settlementMode !== 'usdc' && !isLocalSettlement(settlementMode)) return res.status(400).json({ ok: false, error: 'Choose USDC, Nigerian bank, or Uganda mobile money settlement.' })
        if (isLocalSettlement(settlementMode) && !capabilities.includes('hosted_checkout')) return res.status(400).json({ok:false,error:'Local settlement requires Hosted checkout.'})
        if (currentCheckoutMode === 'agentic' && networks.some(network => !isAgentCheckoutNetwork(network))) return res.status(400).json({ ok: false, error: 'Agent checkout supports Base and Arc only. Remove unsupported networks in Settings.' })
        if (networks.some(network => !developerProductNetworks(currentCheckoutMode, capabilities).includes(network))) return res.status(400).json({ ok: false, error: 'Choose supported settlement networks. X Layer agreements and swaps use their own product settings.' })
        if (capabilities.length === 1 && capabilities[0] === 'arc_agreements' && settlementMode !== 'usdc') return res.status(400).json({ ok: false, error: 'Agreements require Arc USDC settlement.' })
        if (routingRequired && (!networks.length || !networks.includes(defaultNetwork))) return res.status(400).json({ ok: false, error: 'Choose a valid default payment network.' })
        if (settlementMode === 'usdc' && networks.some(network => !recipients[network])) return res.status(400).json({ ok: false, error: 'Add a valid receiving address for every selected network.' })
        if (!allowedOrigins.length) return res.status(400).json({ ok: false, error: 'Add at least one allowed return origin.' })
        if (clean(req.body?.webhookUrl, 300) && !webhookUrl) return res.status(400).json({ ok: false, error: 'Enter a valid HTTPS webhook URL.' })
        if (webhookUrl) await dependencies.validateWebhook(webhookUrl)
        if (isLocalSettlement(settlementMode) && !refundAddress) return res.status(400).json({ ok: false, error: 'Add a valid Base USDC refund address for local settlement.' })
        if (isLocalSettlement(settlementMode) && (!bankCode || !bankName || (!bankAccountNumber && !currentProject.bankAccountCipher))) {
          return res.status(400).json({ ok: false, error: 'Add a payout institution and valid account details for the selected country.' })
        }

        let verifiedBankName = bankAccountNumber ? bankAccountName : currentProject.bankAccountName
        let bankVerifiedAt = currentProject.bankVerifiedAt
        if (isLocalSettlement(settlementMode)) {
          if (currentProject.accountType === 'individual') await (dependencies.requireLocalPayoutEligibility ?? requirePocketBasicKyc)(identity.userId)
          else if (currentProject.businessVerification?.status !== 'approved') return res.status(403).json({ok:false,error:'Complete business verification before enabling local fiat settlement.'})
          if (!dependencies.paycrestReady()) return res.status(503).json({ ok: false, error: 'Local settlement is temporarily unavailable.' })
          const bankChanged = bankCode !== currentProject.bankCode || bankName !== currentProject.bankName || settlementMode !== currentProject.settlementMode
          if (settlementMode === 'ugx') {
            await (dependencies.requireLocalPayoutEligibility ?? requirePocketBasicKyc)(identity.userId)
            const providers = await dependencies.listBanks('UGX')
            if (!ugandaMobileMoneyProviders.includes(bankCode as typeof ugandaMobileMoneyProviders[number]) || !providers.some(p => p.code === bankCode)) return res.status(400).json({ok:false,error:'Choose a supported Uganda mobile money provider.'})
          } else if (ugandaMobileMoneyProviders.includes(bankCode as typeof ugandaMobileMoneyProviders[number])) return res.status(400).json({ok:false,error:'Choose a Nigerian bank for NGN settlement.'})
          if (!bankAccountNumber && bankChanged) return res.status(400).json({ ok: false, error: 'Re-enter the account number after changing the bank.' })
          if (bankAccountNumber) {
            verifiedBankName = clean(await dependencies.verifyBank({ institution: bankCode, accountIdentifier: bankAccountNumber, currency }), 120)
            if (settlementMode === 'ngn' && (!verifiedBankName || verifiedBankName.toLowerCase() === 'ok')) return res.status(503).json({ok:false,error:'The bank did not return an account name. Try again before saving.'})
            if (settlementMode === 'ugx' && !verifiedBankName) return res.status(503).json({ok:false,error:'The provider could not verify this mobile money account. Try again later.'})
            if (!verifiedBankName || verifiedBankName.toLowerCase() === 'ok') verifiedBankName = bankAccountName
            if (!verifiedBankName) return res.status(400).json({ ok: false, error: 'Paycrest verified the account but did not return its name. Enter the account name and save again.' })
            bankVerifiedAt = dependencies.now().toISOString()
          }
          if (!bankVerifiedAt) return res.status(400).json({ ok: false, error: 'Verify the payout details before activating local settlement.' })
        }

        const store = await dependencies.mutate(STORE_KEY, current => {
          const latest = findOwnedProject(current, projectId, identity.userId)
          if (!latest) throw Object.assign(new Error('Developer project not found.'), { status: 404 })
          if (capabilities.some(capability => !isSelectableDeveloperProduct(capability) && !effectiveProductCapabilities(latest).includes(capability))) throw Object.assign(new Error('This product is not open for new integrations.'), { status: 409 })
          if (isLocalSettlement(settlementMode) && latest.accountType !== 'individual' && latest.businessVerification?.status !== 'approved') throw Object.assign(Error('Business verification must be approved for local fiat.'),{status:403})
          const next: DeveloperProject = {
            ...latest, receiptEmails:normalizeReceiptEmailSettings(req.body?.receiptEmails,latest.receiptEmails,dependencies.now().toISOString(),identity.userId), name, website, brandImageUrl, useCase, checkoutMode: currentCheckoutMode, capabilities, productSettingsVersion: 2, settlementMode, xlayerCheckout, bscCheckout, celoCheckout:req.body?.celoCheckout===undefined?latest.celoCheckout:celoCheckout,
            personalKycVerified: isLocalSettlement(settlementMode) && latest.accountType === 'individual' ? true : latest.personalKycVerified,
            settlementStatus: settlementMode === 'usdc' || bankVerifiedAt ? 'ready' : 'review_required',
            arcMainnetChainId: networks.includes('arc') && req.body?.arcMainnetChainId === 5042 ? 5042 : undefined,
            acceptedAssets, checkoutDefaultNetwork, networks, defaultNetwork, recipients, refundAddress, allowedOrigins, webhookUrl,
            bankCode: isLocalSettlement(settlementMode) ? bankCode : latest.bankCode, bankName: isLocalSettlement(settlementMode) ? bankName : latest.bankName, bankAccountName: isLocalSettlement(settlementMode) ? verifiedBankName : latest.bankAccountName, bankVerifiedAt: isLocalSettlement(settlementMode) ? bankVerifiedAt : latest.bankVerifiedAt,
            bankAccountLast4: isLocalSettlement(settlementMode) ? (bankAccountNumber.slice(-4) || latest.bankAccountLast4) : latest.bankAccountLast4,
            bankAccountCipher: isLocalSettlement(settlementMode) ? (bankAccountNumber ? encryptValue(secret, bankAccountNumber) : latest.bankAccountCipher) : latest.bankAccountCipher,
            updatedAt: dependencies.now().toISOString(),
          }
          return { projects: { ...(current?.projects ?? {}), [projectId]: next } }
        })
        return res.json({ ok: true, project: await publicWithIdentity(store.projects[projectId]) })
      }

      if (req.method === 'POST' && action === 'create-key') {
        const environment = developerEnvironment(req.body?.environment, 'live')
        if (environment === 'test') return res.status(409).json({ ok: false, error: 'Create simulation keys from Sandbox in the dashboard. Production projects do not issue test keys.' })
        const personalCheck=currentProject.verificationBeforeLive&&currentProject.accountType==='individual'
        if(personalCheck){
          if(!currentProject.profileCountry)return res.status(409).json({ok:false,error:'Complete personal verification before creating live keys.'})
          await (dependencies.requireLocalPayoutEligibility ?? requirePocketBasicKyc)(identity.userId)
        }
        const checked=personalCheck?{...currentProject,personalKycVerified:true}:currentProject
        if(!verificationComplete(checked))return res.status(409).json({ok:false,error:'Complete verification before creating live keys.'})
        const marketplaceKey=await marketplaceKeyAccess(checked)
        if (!marketplaceKey&&!productionVerificationAllows(checked)) return res.status(409).json({ok:false,error:'Complete the verification required for this payment option before creating production keys.'})
        if (!personalCheck && isLocalSettlement(currentProject.settlementMode) && currentProject.accountType === 'individual') await (dependencies.requireLocalPayoutEligibility ?? requirePocketBasicKyc)(identity.userId)
        if (currentProject.operationalStatus === 'suspended') {
          return res.status(409).json({ ok: false, error: 'This project is suspended. Contact Hash PayLink operations.' })
        }
        if (!marketplaceKey&&currentProject.settlementStatus !== 'ready') {
          return res.status(409).json({ ok: false, error: 'Complete and verify settlement before creating a live key.' })
        }
        if (!currentProject.allowedOrigins.length || (!marketplaceKey&&currentProject.settlementMode === 'usdc' && currentProject.networks.some(network => !currentProject.recipients[network]))) {
          return res.status(409).json({ ok: false, error: 'Complete checkout routing before creating a key.' })
        }
        if (projectCheckoutMode(currentProject) === 'agentic' && currentProject.networks.some(network => !isAgentCheckoutNetwork(network))) return res.status(409).json({ ok: false, error: 'Agent checkout supports Base and Arc only. Update project networks before creating a key.' })
        const environmentNetworks = developerProductNetworks(projectCheckoutMode(currentProject), currentProject.capabilities ?? ['hosted_checkout'])

        if (!marketplaceKey&&currentProject.settlementMode === 'usdc' && !currentProject.networks.some(network => environmentNetworks.includes(network))) {
          return res.status(409).json({ ok: false, error: 'Configure a supported live network before creating this key.' })
        }
        const purpose = req.body?.marketplacePurpose
        if (purpose !== undefined && (!marketplaceKey || (purpose !== 'collection' && purpose !== 'payout'))) {
          return res.status(400).json({ok:false,error:'Invalid marketplace key purpose.'})
        }
        const rawKey = dependencies.createSecret(purpose === 'collection' ? 'hpl_xpay' : purpose === 'payout' ? 'hpl_payout' : 'hpl_live')
        const key: DeveloperKey = {
          id: dependencies.createKeyId(), name: clean(req.body?.name, 60) || 'Backend key',
          prefix: rawKey.slice(0, 18), digest: keyDigest(secret, rawKey), environment, createdAt: dependencies.now().toISOString(),
        }
        let next: DeveloperProject | undefined
        await dependencies.mutate(STORE_KEY, current => {
          const latest = findOwnedProject(current, projectId, identity.userId)
          if (!latest) throw Object.assign(new Error('Developer project not found.'), { status: 404 })
          if(latest.accountType!==currentProject.accountType||latest.profileCountry!==currentProject.profileCountry||projectBuilderProfileId(latest)!==projectBuilderProfileId(currentProject))throw Object.assign(Error('App profile changed. Review the app again.'),{status:409})
          const eligible=personalCheck?{...latest,personalKycVerified:true}:latest
          if(!verificationComplete(eligible))throw Object.assign(Error('Verification required.'),{status:409})
          if(marketplaceKey&&(latest.accountType!==currentProject.accountType||JSON.stringify(latest.capabilities)!==JSON.stringify(currentProject.capabilities)||JSON.stringify(latest.businessVerification)!==JSON.stringify(currentProject.businessVerification)||latest.operationalStatus!=='active'))throw Object.assign(Error('Marketplace access changed; retry.'),{status:409})
          if (!marketplaceKey&&(!productionVerificationAllows(eligible) || latest.operationalStatus==='suspended' || latest.settlementStatus!=='ready')) throw Object.assign(Error('Production access requires complete setup and any verification required for this payment option.'),{status:409})
          if (latest.keys.filter(item => !item.revokedAt && (!item.expiresAt || Date.parse(item.expiresAt) > dependencies.now().getTime())).length >= 10) throw Object.assign(new Error('Revoke an active API key before creating another.'), { status: 409 })
          next = { ...eligible, keys: retainDeveloperKeys([...latest.keys, key], dependencies.now().getTime()), updatedAt: dependencies.now().toISOString() }
          return { projects: { ...(current?.projects ?? {}), [projectId]: next } }
        })
        if (!next) throw new Error('API key could not be stored.')
        const publicKeys = projectPublic(next).keys
        return res.status(201).json({ ok: true, apiKey: rawKey, key: publicKeys[publicKeys.length - 1] })
      }

      if (req.method === 'POST' && action === 'revoke-key') {
        const keyId = clean(req.body?.keyId, 80)
        const revokedAt = dependencies.now().toISOString()
        if (!currentProject.keys.some(key => key.id === keyId)) return res.status(404).json({ ok: false, error: 'API key not found.' })
        let next: DeveloperProject | undefined
        await dependencies.mutate(STORE_KEY, current => {
          const latest = findOwnedProject(current, projectId, identity.userId)
          if (!latest) throw Object.assign(new Error('Developer project not found.'), { status: 404 })
          if (!latest.keys.some(key => key.id === keyId)) throw Object.assign(new Error('API key not found.'), { status: 404 })
          next = { ...latest, keys: latest.keys.map(key => key.id === keyId && !key.revokedAt ? { ...key, revokedAt } : key), updatedAt: revokedAt }
          return { projects: { ...(current?.projects ?? {}), [projectId]: next } }
        })
        if (!next) throw new Error('API key could not be revoked.')
        return res.json({ ok: true, project: projectPublic(next) })
      }

      if (req.method === 'POST' && action === 'rotate-webhook-secret') {
        if (!currentProject.webhookUrl) return res.status(409).json({ ok: false, error: 'Save a webhook URL before creating its secret.' })
        const webhookSecret = dependencies.createSecret('whsec')
        let next: DeveloperProject | undefined
        await dependencies.mutate(STORE_KEY, current => {
          const latest = findOwnedProject(current, projectId, identity.userId)
          if (!latest?.webhookUrl) throw Object.assign(new Error('Save a webhook URL before creating its secret.'), { status: 409 })
          next = { ...latest, webhookSecretCipher: encryptValue(secret, webhookSecret), updatedAt: dependencies.now().toISOString() }
          return { projects: { ...(current?.projects ?? {}), [projectId]: next } }
        })
        if (!next) throw new Error('Webhook secret could not be stored.')
        return res.status(201).json({ ok: true, webhookSecret, project: projectPublic(next) })
      }

      return res.status(400).json({ ok: false, error: 'Unknown developer project action.' })
    } catch (error) {
      const status = statusCode(error)
      if (status >= 500) console.error('[developer-projects] request failed:', error instanceof Error ? error.message : String(error))
      return res.status(status).json({ ok: false, error: status >= 500 ? 'Developer projects are temporarily unavailable.' : (error as Error).message })
    }
  }
}

function policyForDeveloperProject(
  project: DeveloperProject,
  environment: DeveloperEnvironment,
  secret: string,
): DeveloperCheckoutPolicy | null {
  if (project.removal || secret.length < 32 || !productionVerificationAllows(project) || project.settlementStatus !== 'ready' || project.operationalStatus === 'suspended') return null
  const allowedNetworks = environment === 'test'
    ? new Set<DeveloperNetwork>()
    : new Set<DeveloperNetwork>(developerProductNetworks(projectCheckoutMode(project), project.capabilities ?? ['hosted_checkout']))
  if (isLocalSettlement(project.settlementMode) && environment !== 'live') return null
  const paymentOptions = isLocalSettlement(project.settlementMode)
    ? (project.refundAddress ? [{ network: 'base' as const, recipient: project.refundAddress }] : [])
    : project.networks.flatMap(network => (
        allowedNetworks.has(network) && (network !== 'arc' || project.arcMainnetChainId === 5042) && project.recipients[network]
          ? [{ network, recipient: project.recipients[network]! }]
          : []
      ))
  if (!paymentOptions.length && (environment !== 'live' || needsSettlementRouting(effectiveProductCapabilities(project)))) return null
  if (isLocalSettlement(project.settlementMode)) {
    if (!project.bankAccountCipher || !project.bankCode || !project.bankName || !project.bankAccountName || !project.refundAddress) return null
    return {
      partnerId: project.id,
      profileCountry:project.profileCountry,accountType:project.accountType ?? 'business',
      ownerId: project.ownerId,
      ownerEmail: project.ownerEmail,
      merchantName: productDisplayName(project.id, project.name),
      brandImageUrl: project.brandImageUrl,
      allowedOrigins: project.allowedOrigins,
      defaultNetwork: 'base',
      payerDefaultNetwork: project.defaultNetwork,
      checkoutDefaultNetwork: project.checkoutDefaultNetwork,
      acceptedAssets: project.acceptedAssets,
      stablecoinPaymentOptions: project.networks.flatMap(network=>allowedNetworks.has(network)&&(network!=='arc'||project.arcMainnetChainId===5042)&&project.recipients[network]?[{network,recipient:project.recipients[network]!}]:[]),
      payerOptions: project.networks.flatMap(network=>acceptedCheckoutAssets(network,project.acceptedAssets).map(asset=>({network,asset}))),
      xlayerCheckout: currentXLayerCheckoutConfig(project.xlayerCheckout),
      celoCheckout: project.celoCheckout,
    bscCheckout: project.bscCheckout,
      paymentOptions,
      settlementMode: project.settlementMode,
      environment,
      checkoutMode: projectCheckoutMode(project),
      capabilities: productionCapabilities(project),
      nairaSettlement: {
        bankCode: project.bankCode,
        bankName: project.bankName,
        accountName: project.bankAccountName,
        accountNumber: decryptValue(secret, project.bankAccountCipher),
        refundAddress: project.refundAddress,
      },
      webhookConfigured: Boolean(project.webhookUrl && project.webhookSecretCipher),
      arcAgreementPilot: project.arcAgreementPilot,
      projectManaged: true,
    }
  }
  const defaultNetwork = paymentOptions.some(option => option.network === project.defaultNetwork)
    ? project.defaultNetwork
    : paymentOptions[0]?.network ?? 'arc'
  return {
    partnerId: project.id,
      profileCountry:project.profileCountry,accountType:project.accountType ?? 'business',
    acceptedAssets: project.acceptedAssets,
    checkoutDefaultNetwork: project.checkoutDefaultNetwork,
    celoCheckout: project.celoCheckout,
    bscCheckout: project.bscCheckout,
    xlayerCheckout: currentXLayerCheckoutConfig(project.xlayerCheckout),
    ownerId: project.ownerId,
    ownerEmail: project.ownerEmail,
    merchantName: productDisplayName(project.id, project.name),
    brandImageUrl: project.brandImageUrl,
    allowedOrigins: project.allowedOrigins,
    defaultNetwork,
    paymentOptions,
    settlementMode: 'usdc',
    environment,
    checkoutMode: projectCheckoutMode(project),
    capabilities: productionCapabilities(project),
    webhookConfigured: Boolean(project.webhookUrl && project.webhookSecretCipher),
    arcAgreementPilot: project.arcAgreementPilot,
    projectManaged: true,
  }
}

export function developerPolicyFromStore(store: DeveloperStore | undefined, apiKey: string, secret: string, scope: ReturnType<typeof cliRequestScope> = null, now = Date.now()): DeveloperCheckoutPolicy | null {
  const requestedEnvironment: DeveloperEnvironment | null = (apiKey.startsWith('hpl_live_') || apiKey.startsWith('hpl_app_')) ? 'live' : apiKey.startsWith('hpl_test_') ? 'test' : null
  if (!requestedEnvironment || secret.length < 32) return null
  const digest = keyDigest(secret, apiKey)
  for (const project of Object.values(store?.projects ?? {})) {
    const key = project.keys.find(item => !item.revokedAt && safeDigestEqual(item.digest, digest))
    if (!key) continue
    if (key.expiresAt && (!Number.isFinite(Date.parse(key.expiresAt)) || Date.parse(key.expiresAt) <= now)) return null
    if (scope === 'wallet:swap' && !key.scopes?.includes(scope)) return null
    if (apiKey.startsWith('hpl_app_') && (!scope || scope === 'keys:manage' || scope === 'project:delete' || !key.scopes?.includes(scope)
      || !key.expiresAt || !Number.isFinite(Date.parse(key.expiresAt)) || Date.parse(key.expiresAt) <= now
      || projectCheckoutMode(project) !== 'human')) return null
    const keyEnvironment: DeveloperEnvironment = key.environment ?? (key.prefix.startsWith('hpl_test_') ? 'test' : 'live')
    if (keyEnvironment !== requestedEnvironment) continue
    const policy = policyForDeveloperProject(project, keyEnvironment, secret)
    return policy ? { ...policy, swapPermission: Boolean(key.scopes?.includes('wallet:swap')) } : null
  }
  return null
}

// Agreement/project integrations require a general key, never a scoped checkout key.
export function developerGeneralProjectPolicyFromStore(
  store: DeveloperStore | undefined, projectId: string, environment: DeveloperEnvironment,
  secret: string, now = Date.now(),
): DeveloperCheckoutPolicy | null {
  const project = store?.projects?.[projectId]
  if (!project) return null
  const hasActiveEnvironmentKey = project.keys.some(key => {
    if (key.revokedAt || key.scopes || /^hpl_(app|xpay|payout)_/.test(key.prefix)
      || (key.expiresAt && !(Date.parse(key.expiresAt) > now))) return false
    return (key.environment ?? (key.prefix.startsWith('hpl_test_') ? 'test' : 'live')) === environment
  })
  return hasActiveEnvironmentKey ? policyForDeveloperProject(project, environment, secret) : null
}

export async function resolveDeveloperProjectPolicy(
  projectId: string, environment: DeveloperEnvironment,
): Promise<DeveloperCheckoutPolicy | null> {
  const secret = defaults.portalSecret()
  if (!defaults.hasStore() || secret.length < 32) return null
  return developerGeneralProjectPolicyFromStore(await defaults.read(STORE_KEY), projectId, environment, secret)
}

// A previously authenticated selection session grants access only to its own order.
// Recheck project eligibility without keeping the merchant's API key in that session.
/** No HTTP exposure. Resolve ownership from the same record used for live eligibility. */
export async function standaloneBaseBusiness(projectId:string) {
  const secret=defaults.portalSecret()
  if(!defaults.hasStore()||secret.length<32)return null
  const project=(await defaults.read(STORE_KEY))?.projects?.[projectId]
  return baseBusinessSetupPolicy(projectId,project)
}

// Owner setup needs no bank account decryption. This is not permission to collect payments.
export async function baseBusinessSetupPolicy(projectId:string,project:DeveloperProject|undefined){
  if(!project||project.id!==projectId||!project.ownerId||project.businessPausedAt||project.removal||
    project.profileCountry!=='NG'||!['usdc','ngn'].includes(project.settlementMode)||
    project.settlementStatus!=='ready'||projectCheckoutMode(project)!=='human'||
    !productionCapabilities(project).includes('hosted_checkout')||
    project.capabilities?.includes('marketplace_payments')||
    !project.networks?.includes('base')||!project.recipients?.base||
    !acceptedCheckoutAssets('base',project.acceptedAssets).includes('USDC'))return null
  if(project.accountType==='individual'){
    const identity=await readPocketKycLevel(project.ownerId)
    if(identity.level!=='advanced'||identity.country!=='NG')return null
  }else if((project.accountType??'business')!=='business'||project.businessVerification?.status!=='approved')return null
  return {projectId,owner:project.ownerId,profile:projectBuilderProfileId(project),
    recipient:project.recipients.base,refundAddress:project.refundAddress}
}

export async function resolveCheckoutSelectionPolicy(projectId:string) {
  const secret=defaults.portalSecret()
  if(!defaults.hasStore()||secret.length<32)return null
  const project=(await defaults.read(STORE_KEY))?.projects?.[projectId]
  return project?policyForDeveloperProject(project,'live',secret):null
}

// Hosted Trade authenticates developer requests with scoped keys separately.
// Participant recovery and project eligibility must not require a general key.
export function arcTradeProjectPolicyFromStore(store:DeveloperStore|undefined,projectId:string,environment:DeveloperEnvironment,secret:string):DeveloperCheckoutPolicy|null {
  const project=store?.projects?.[projectId]
  if(environment!=='live'||!project||projectCheckoutMode(project)!=='human'||project.settlementMode!=='usdc'
    ||!project.capabilities?.includes('arc_agreements')||project.arcMainnetChainId!==5042
    ||!project.networks.includes('arc')||!project.recipients.arc||!project.webhookUrl||!project.webhookSecretCipher)return null
  return policyForDeveloperProject(project,'live',secret)
}
export async function resolveArcTradeProjectPolicy(projectId:string,environment:DeveloperEnvironment):Promise<DeveloperCheckoutPolicy|null>{
  const secret=defaults.portalSecret()
  if(!defaults.hasStore()||secret.length<32)return null
  return arcTradeProjectPolicyFromStore(await defaults.read(STORE_KEY),projectId,environment,secret)
}

export function developerWebhookSignature(signingSecret: string, timestamp: string, rawBody: string) {
  return createHmac('sha256', signingSecret).update(`${timestamp}.${rawBody}`).digest('hex')
}

export function buildDeveloperWebhookRequest(
  signingSecret: string,
  event: string,
  data: Record<string, unknown>,
  input: { attemptedAt: string; eventId?: string; createdAt?: string },
) {
  const attemptedAtMs = Date.parse(input.attemptedAt)
  if (!Number.isFinite(attemptedAtMs)) throw new Error('Webhook attempt time is invalid.')
  const eventId = input.eventId ?? `evt_${randomUUID().replace(/-/g, '').slice(0, 20)}`
  const payload = JSON.stringify({ id: eventId, event, createdAt: input.createdAt ?? input.attemptedAt, data })
  const timestamp = Math.floor(attemptedAtMs / 1000).toString()
  return { eventId, payload, timestamp, signature: developerWebhookSignature(signingSecret, timestamp, payload) }
}

// Keep the exported name for existing callers; settlementMode binds the local currency.
export async function prepareDeveloperNairaCheckout(policy: DeveloperCheckoutPolicy, checkoutId: string, requestedUsdc: string, dependencies = {availability:resolvePaycrestOfframpAvailability,createOrder:createPaycrestOfframpOrder}, orderPrice?:{currency:string;amount:string}) {
  const settlement = policy.nairaSettlement
  const amount = Number(requestedUsdc)
  if (!isLocalSettlement(policy.settlementMode) || !settlement) throw new Error('Local settlement is not configured for this project.')
  // Recheck personal KYC immediately before a provider operation, not just at setup.
  if (policy.accountType === 'individual') {
    if (!policy.ownerId) throw Object.assign(Error('Verified account owner is required.'),{status:403})
    await requirePocketBasicKyc(policy.ownerId)
  }
  if (!Number.isFinite(amount) || amount <= 0) throw Object.assign(new Error('Enter a positive USDC checkout amount.'), { status: 400 })
  const currency = developerSettlementCurrency(policy.settlementMode)
  const availability = await dependencies.availability({ amount: requestedUsdc, network: 'base', token: 'USDC', fiat: currency })
  if (!availability.exact) {
    throw Object.assign(new Error(`Up to ${availability.availableUsdc} USDC is available now. Enter this amount or less.`), { status: 409, code: 'PAYCREST_AMOUNT_UNAVAILABLE' })
  }
  const rate = availability.rate
  const amountNgn = orderPrice?.currency===currency?orderPrice.amount:(amount * rate).toFixed(2)
  const order = await dependencies.createOrder({
    intentId: checkoutId,
    merchantId: policy.partnerId,
    amountNgn,
    fiatCurrency: currency,
    estimatedAmountUsdc: requestedUsdc,
    bankCode: settlement.bankCode,
    accountNumber: settlement.accountNumber,
    accountName: settlement.accountName,
    bankName: settlement.bankName,
    refundAddress: settlement.refundAddress,
    payerName: policy.merchantName,
    source: 'hosted-checkout',
    memo: policy.merchantName,
  })
  if(orderPrice?.currency===currency&&Number(order.amount_ngn)!==Number(orderPrice.amount))throw Error('Provider settlement price did not match the order. Start a new checkout.')
  return {
    provider: 'paycrest' as const,
    orderId: order.paycrest_order_id,
    intentId: order.intent_id,
    requestedUsdc,
    payableUsdc: order.amount_usdc,
    fees:order.merchant_fees,netAmountNgn:order.merchant_net_fiat,
    amountNgn: order.amount_ngn,
    receiveAddress: order.receive_address,
    bankName: order.bank_name ?? settlement.bankName,
    bankLast4: order.bank_last4 ?? settlement.accountNumber.slice(-4),
    accountName: order.bank_account_name ?? settlement.accountName,
    validUntil: order.valid_until,
    status: order.status,
  }
}

export type DeveloperWebhookDispatchResult =
  | Readonly<{ status: 'sent'; eventId: string; responseStatus: number }>
  | Readonly<{
      status: 'skipped'
      reason: 'invalid_partner' | 'store_unavailable' | 'portal_secret_unavailable' | 'project_unavailable' | 'webhook_unconfigured'
    }>

export async function dispatchDeveloperWebhook(
  partnerId: string,
  event: string,
  data: Record<string, unknown>,
  delivery?: { eventId: string; createdAt: string },
): Promise<DeveloperWebhookDispatchResult> {
  if (!partnerId.startsWith('dev_')) return { status: 'skipped', reason: 'invalid_partner' }
  if (!defaults.hasStore()) return { status: 'skipped', reason: 'store_unavailable' }
  const secret = defaults.portalSecret()
  if (secret.length < 32) return { status: 'skipped', reason: 'portal_secret_unavailable' }
  const store = await defaults.read(STORE_KEY)
  const project = store?.projects?.[partnerId]
  if (!project) return { status: 'skipped', reason: 'project_unavailable' }
  if (!project.webhookUrl || !project.webhookSecretCipher) {
    return { status: 'skipped', reason: 'webhook_unconfigured' }
  }
  const signingSecret = decryptValue(secret, project.webhookSecretCipher)
  const attemptedAt = defaults.now().toISOString()
  if(typeof data.checkoutId==='string'&&event.startsWith('payment.')) {
    const checkoutSessionId=await (await import('./checkout-selection.js')).checkoutSelectionForChild(data.checkoutId)
    if(checkoutSessionId)data={...data,checkoutSessionId}
  }
  const { eventId, payload, timestamp, signature } = buildDeveloperWebhookRequest(signingSecret, event, data, {
    attemptedAt,
    eventId: delivery?.eventId,
    createdAt: delivery?.createdAt,
  })
  let responseStatus: number | undefined
  let failure = ''
  try {
    responseStatus = await postPublicWebhook(project.webhookUrl, payload, { 'content-type': 'application/json', 'user-agent': 'HashPayLink-Webhooks/1.0', 'x-hashpaylink-event': eventId, 'x-hashpaylink-signature': `t=${timestamp},v1=${signature}` })
    if (responseStatus < 200 || responseStatus >= 300) failure = `Webhook returned HTTP ${responseStatus}.`
  } catch (error) {
    failure = error instanceof Error ? error.message.slice(0, 180) : 'Webhook delivery failed.'
  }
  await defaults.mutate(STORE_KEY, current => {
    const latest = current?.projects?.[partnerId]
    if (!latest) return current ?? { projects: {} }
    const delivery = { id: eventId, event, status: failure ? 'failed' as const : 'delivered' as const, ...(responseStatus ? { responseStatus } : {}), attemptedAt, ...(failure ? { error: failure } : {}) }
    return { projects: { ...(current?.projects ?? {}), [partnerId]: { ...latest, webhookDeliveries: [...(latest.webhookDeliveries ?? []).filter(item => item.id !== eventId), delivery].slice(-100) } } }
  })
  if (failure) throw new Error(failure)
  return { status: 'sent', eventId, responseStatus: responseStatus! }
}

export async function resolveDeveloperApiKeyPolicy(req: Pick<Request, 'headers'> & Partial<Pick<Request, 'method' | 'originalUrl' | 'query' | 'body'>>): Promise<DeveloperCheckoutPolicy | null> {
  const secret = defaults.portalSecret()
  if (!defaults.hasStore() || secret.length < 32) return null
  const bearer = String(req.headers.authorization ?? '').match(/^Bearer\s+(.+)$/i)?.[1]?.trim()
  const apiKey = clean(req.headers['x-api-key'], 240) || bearer || ''
  if (apiKey.startsWith('hpl_cli_')) {
    const grant = await resolveCliGrant(apiKey, cliRequestScope(req))
    if (!grant) return null
    const project = (await defaults.read(STORE_KEY))?.projects[grant.projectId]
    if (!project || project.ownerId !== grant.ownerId || projectCheckoutMode(project) !== 'human') return null
    return policyForDeveloperProject(project, 'live', secret)
  }
  return developerPolicyFromStore(await defaults.read(STORE_KEY), apiKey, secret, cliRequestScope(req))
}

export default createDeveloperProjectsHandler()


// Scoped backend keys are deliberately separate from ordinary developer keys.
export function createScopedDeveloperKeysHandler(
  dependencies: Dependencies = defaults,
  grantResolver = resolveCliGrant,
) {
  const publicKey = (key: DeveloperKey) => ({
    id: key.id, name: key.name, scopes: key.scopes, expiresAt: key.expiresAt,
    createdAt: key.createdAt, revokedAt: key.revokedAt, createdByGrant: key.createdByGrant,
  })
  return async (req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store')
    if (req.method !== 'POST') return res.status(405).json({ ok: false, error: 'Method not allowed.' })
    try {
      if (!dependencies.hasStore() || dependencies.portalSecret().length < 32) throw Object.assign(new Error(), { status: 503 })
      const token = String(req.headers.authorization ?? '').match(/^Bearer (hpl_cli_[a-f0-9]{64})$/)?.[1] ?? ''
      const grant = await grantResolver(token, 'keys:manage')
      if (!grant) return res.status(403).json({ ok: false, error: 'Owner-approved keys:manage access is required.' })
      const action = req.body?.action
      if (!['create', 'list', 'revoke'].includes(action)) return res.status(400).json({ ok: false, error: 'Unsupported key action.' })
      const store = await dependencies.read(STORE_KEY)
      const project = findOwnedProject(store, grant.projectId, grant.ownerId)
      if (!project) return res.status(404).json({ ok: false, error: 'Project not found.' })
      if (action === 'list') return res.json({ ok: true, projectId: project.id, keys: project.keys.filter(key => key.scopes).map(publicKey) })
      const at = dependencies.now().toISOString()
      const keyId = clean(req.body?.keyId, 80)
      const operationId = clean(req.body?.operationId, 128)
      const name = clean(req.body?.name, 60)
      const rawKey = typeof req.body?.apiKey === 'string' ? req.body.apiKey : ''
      const scopes = req.body?.scopes
      const days = Number(req.body?.expiresInDays)
      let requestDigest = ''
      if (action === 'create') {
        if (!/^[a-zA-Z0-9:_-]{16,128}$/.test(operationId) || !/^hpl_app_[a-f0-9]{64}$/.test(rawKey)
          || !name || !Number.isInteger(days) || days < 1 || days > 30
          || !Array.isArray(scopes) || !scopes.length || scopes.length > 11 || new Set(scopes).size !== scopes.length
          || scopes.some(scope => !['project:read', 'checkout:read', 'checkout:create', 'agreement:read', 'agreement:create', 'agreement:recipient', 'agreement:fund', 'xstocks-agreement:read', 'wallet:connect', 'wallet:arc', 'wallet:stocks:read', 'wallet:swap', 'xstocks-agreement:create'].includes(scope) || !grant.scopes.includes(scope))) {
          return res.status(400).json({ ok: false, error: 'Use a unique operation id, a scoped key, 1-30 days, and permissions included in the approved grant.' })
        }
        requestDigest = keyDigest(dependencies.portalSecret(), JSON.stringify([rawKey, name, [...scopes].sort(), days]))
      }
      let result!: DeveloperKey
      let replayed = false
      await dependencies.mutate(STORE_KEY, current => {
        const latest = findOwnedProject(current, grant.projectId, grant.ownerId)
        if (!latest) throw Object.assign(new Error('Project not found.'), { status: 404 })
        if (action === 'create') {
          if (projectCheckoutMode(latest) !== 'human' || !policyForDeveloperProject(latest, 'live', dependencies.portalSecret())) {
            throw Object.assign(new Error('An active, ready human checkout project is required.'), { status: 409 })
          }
          if (scopes.some((scope: string) => (scope.startsWith('agreement:') || scope === 'wallet:arc'))
            && (!latest.capabilities?.includes('arc_agreements') || latest.settlementMode !== 'usdc'
              || latest.arcMainnetChainId !== 5042 || !latest.networks.includes('arc') || !latest.recipients.arc
              || !latest.webhookUrl || !latest.webhookSecretCipher)) {
            throw Object.assign(new Error('Agreement keys require Arc Mainnet USDC routing, the Agreements product and a signed webhook.'), { status: 409 })
          }
          if (scopes.some((scope: string) => scope.startsWith('xstocks-agreement:'))
            && !latest.capabilities?.includes('xstocks_agreements')) {
            throw Object.assign(new Error('xStocks Agreement keys require the separate xStocks Agreements capability.'), { status: 409 })
          }
          if (scopes.includes('wallet:swap') && !effectiveProductCapabilities(latest).some(capability => capability === 'swap_arc' || capability === 'swap_xlayer')) {
            throw Object.assign(new Error('Select a Swap network in project settings before creating a Swap key.'), {status:409})
          }
          const previous = latest.keys.find(key => key.operationId === operationId)
          if (previous) {
            if (previous.requestDigest !== requestDigest || previous.revokedAt || Date.parse(previous.expiresAt ?? '') <= dependencies.now().getTime()) {
              throw Object.assign(new Error('The operation id is already used or its key is inactive.'), { status: 409 })
            }
            result = previous; replayed = true
            return current!
          }
          const digest = keyDigest(dependencies.portalSecret(), rawKey)
          if (latest.keys.some(key => safeDigestEqual(key.digest, digest))) throw Object.assign(new Error('Key material is already registered.'), { status: 409 })
          if (latest.keys.filter(key => !key.revokedAt && (!key.expiresAt || Date.parse(key.expiresAt) > dependencies.now().getTime())).length >= 10) {
            throw Object.assign(new Error('Revoke an active key before creating another.'), { status: 409 })
          }
          result = { id: dependencies.createKeyId(), name, prefix: rawKey.slice(0, 18), digest, environment: 'live',
            createdAt: at, expiresAt: new Date(dependencies.now().getTime() + days * 86400000).toISOString(),
            scopes: [...scopes].sort(), createdByGrant: grant.id, operationId, requestDigest }
        } else {
          const previous = latest.keys.find(key => key.id === keyId && key.scopes)
          if (!previous) throw Object.assign(new Error('Scoped key not found.'), { status: 404 })
          result = { ...previous, revokedAt: previous.revokedAt ?? at }
        }
        const next = { ...latest,
          keys: action === 'create' ? retainDeveloperKeys([...latest.keys, result], dependencies.now().getTime()) : latest.keys.map(key => key.id === result.id ? result : key),
          operations: [...(latest.operations ?? []), { id: randomUUID(), action: action === 'create' ? 'cli_key_created' as const : 'cli_key_revoked' as const,
            actor: grant.ownerId, reason: 'Owner-approved CLI access', details: { grantId: grant.id, keyId: result.id }, createdAt: at }].slice(-100),
          updatedAt: at }
        return { projects: { ...(current?.projects ?? {}), [latest.id]: next } }
      })
      return res.status(action === 'create' && !replayed ? 201 : 200).json({ ok: true, projectId: project.id, replayed, key: publicKey(result) })
    } catch (error) {
      const status = statusCode(error)
      return res.status(status).json({ ok: false, error: status < 500 ? (error as Error).message : 'Scoped keys are temporarily unavailable.' })
    }
  }
}

// Participant recovery does not depend on retaining a general developer key.
// This check gates new escrow creation/funding only; recovery remains available.
export async function resolveXStocksAgreementProjectEnabled(projectId: string): Promise<boolean> {
  if (!defaults.hasStore()) return false
  const project = (await defaults.read(STORE_KEY))?.projects[projectId]
  return Boolean(project && projectCheckoutMode(project) === 'human'
    && !project.removal && project.operationalStatus !== 'suspended' && verificationAllowsLive(project.businessVerification) && project.settlementStatus === 'ready'
    && project.capabilities?.includes('xstocks_agreements'))
}

export async function resolveWalletSwapProjectEnabled(projectId:string,rail:'arc'|'xlayer'):Promise<boolean>{
  if(!defaults.hasStore())return false
  const project=(await defaults.read(STORE_KEY))?.projects[projectId]
  return Boolean(project&&projectCheckoutMode(project)==='human'&&!project.removal&&project.operationalStatus!=='suspended'&&verificationAllowsLive(project.businessVerification)&&project.settlementStatus==='ready'
    &&effectiveProductCapabilities(project).includes(rail==='arc'?'swap_arc':'swap_xlayer'))
}

export async function resolveStockCheckoutProjectEnabled(projectId:string,recipient:string,asset:string,swap=false):Promise<boolean>{
 if(swap||!isXLayerCheckoutAsset(asset))return false
 const project=(await defaults.read(STORE_KEY))?.projects?.[projectId]
 return Boolean(project&&projectCheckoutMode(project)==='human'&&!project.removal&&project.operationalStatus!=='suspended'&&verificationAllowsLive(project.businessVerification)&&project.settlementStatus==='ready'
  &&project.capabilities?.includes('hosted_checkout')&&['usdc','ngn'].includes(project.settlementMode)
  &&project.xlayerCheckout?.recipient.toLowerCase()===recipient.toLowerCase()&&project.xlayerCheckout.assets.includes(asset.toLowerCase())
  &&(!swap||effectiveProductCapabilities(project).includes('swap_xlayer')))
}

// This route receives a bounded raw file before the general JSON body parser.
export async function developerVerificationUploadHandler(req:Request,res:Response){
  if(req.method!=='POST')return res.status(405).json({ok:false,error:'Method not allowed.'})
  const bytes=req.body
  req.body={action:'verification-upload',projectId:req.query.projectId,revision:Number(req.query.revision),slot:req.query.slot,filename:req.headers['x-file-name'],bytes}
  return createDeveloperProjectsHandler()(req,res)
}

export async function resolveBscCheckoutProjectEnabled(projectId:string,recipient:string,asset:string):Promise<boolean>{
 if(!defaults.hasStore())return false
 const project=(await defaults.read(STORE_KEY))?.projects?.[projectId]
 return Boolean(project&&projectCheckoutMode(project)==='human'&&!project.removal&&project.operationalStatus!=='suspended'&&verificationAllowsLive(project.businessVerification)&&project.settlementStatus==='ready'
 &&project.capabilities?.includes('hosted_checkout')&&['usdc','ngn'].includes(project.settlementMode)
 &&project.bscCheckout?.recipient.toLowerCase()===recipient.toLowerCase()&&project.bscCheckout.assets.includes(asset.toLowerCase()))
}
