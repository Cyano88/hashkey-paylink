import {HistoryFilter} from '../developer/AssetMark'
import {PortalAmount} from '../developer/PortalAmount'
import {AssetMark} from '../developer/AssetMark'
import {useTheme} from '../lib/ThemeContext'
import {Moon,Sun} from 'lucide-react'
import MarketplaceBalancesPanel from '../developer/MarketplaceBalancesPanel'
import {MARKETPLACE_WITHDRAWAL_MINIMUMS} from '../lib/marketplaceWithdrawalPolicy'
import MarketplaceAccessRequest from '../developer/MarketplaceAccessRequest'
import ProjectTeam from '../developer/ProjectTeam'
import BuilderCountryPanel from '../developer/BuilderCountryPanel'
import BankAccountName from '../developer/BankAccountName'
import EnablePocketWallets from '../developer/EnablePocketWallets'
import PersonalVerificationPanel from '../developer/PersonalVerificationPanel'
import PocketReceivingWallet from '../developer/PocketReceivingWallet'
import useDiscardChanges from '../developer/useDiscardChanges'
import {useGreeting} from '../developer/useGreeting'
import VerifiedMark,{verifiedLabel,VerificationIcon} from '../developer/VerifiedMark'
import ProfileSwitcher from '../developer/ProfileSwitcher'
import {PERSONAL_PROFILE,builderProfileReady,builderProfilesForProjects,projectBuilderProfileId,type BuilderProfile} from '../lib/builderProfiles'
import SandboxPanel from '../developer/SandboxPanel'
import {productionVerificationAllows,verificationComplete} from '../lib/developerAccess'
import BuilderQuickstart from '../developer/BuilderQuickstart'
import ReceiptEmailSettings from '../developer/ReceiptEmailSettings'
import {defaultReceiptEmailSettings,type ReceiptEmailSettings as ReceiptEmailPreferences}from'../lib/receiptEmailSettings'
import {defaultBusinessSummaryPreferences} from '../lib/businessSummaryPreferences'
import BscCheckoutSettings from '../developer/BscCheckoutSettings'
import type {BscCheckoutConfig} from '../lib/bscCheckoutConfig'
import DeveloperLoadingSkeleton from '../components/DeveloperLoadingSkeleton'
import {CHECKOUT_NETWORK_ORDER} from '../lib/checkoutStablecoins'
import {acceptedCheckoutAssets,CHECKOUT_ACCEPTANCE,type CheckoutAcceptance} from '../lib/checkoutAcceptance'
import RemoveAppPanel from '../developer/RemoveAppPanel'
import AccountHome from '../developer/AccountHome'
import BusinessVerificationPanel from '../developer/BusinessVerificationPanel'
import type {BusinessVerification} from '../developer/verificationTypes'
import { useDeveloperSignOut } from '../developer/DeveloperSignOut'
import AccountMenu from '../developer/AccountMenu'
import AppTotals,{primeTotals} from '../developer/AppTotals'
import AppsPanel from '../developer/AppsPanel'
import CreateProjectCard, { type CreateProjectForm } from '../developer/CreateProjectCard'
import ProductPicker from '../developer/ProductPicker'
import XLayerCheckoutSettings from '../developer/XLayerCheckoutSettings'
import type { XLayerCheckoutConfig } from '../lib/xlayerCheckoutConfig'
import {needsSettlementRouting, type ProductCapability} from '../lib/developerProducts'
import { isAgentCheckoutNetwork, developerProductNetworks } from '../lib/developerNetworkPolicy'
import PaymentActivityPanel from '../developer/PaymentListPanel'
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { Link, useLocation, useSearchParams } from 'react-router-dom'
import ConnectAgent from '../developer/ConnectAgent'
import { CliGuide, OverviewPanel, type PortalSection } from '../developer/PortalPanels'
import { usePrivy } from '@privy-io/react-auth'
import { ArrowRight, Clock3, Store, X, ChevronsLeft, ChevronsRight, Menu, BookOpen, Building2, Home, ArrowLeft, LayoutDashboard, CreditCard, Code2, Settings2, Bot, Check, ChevronRight, Copy, KeyRound, Loader2, LogOut, Plus, RotateCw, UsersRound, UserRound, Webhook } from 'lucide-react'
import PocketEmailLogin from '../pocket/components/PocketEmailLogin'
import PocketSelect from '../pocket/components/PocketSelect'
import { cn, copyToClipboard } from '../lib/utils'

type Network = 'base' | 'arbitrum' | 'arc' | 'ethereum' | 'polygon' | 'solana'
type Capability = ProductCapability
type CheckoutMode = 'human' | 'agentic'
type Project = {
  builderProfileId?: string
  profileCountry?:string
  accountType?: 'individual'|'business'
  verificationBeforeLive?:boolean
  personalKycVerified?: boolean
  productionAccess?: boolean
  removal?: {status:'closed'|'deleted';at:string}
  businessVerification?: BusinessVerification
  acceptedAssets?: CheckoutAcceptance
  checkoutDefaultNetwork?: 'xlayer'|'bsc'
  celoCheckout?:{recipient:string}
  bscCheckout?:BscCheckoutConfig
  bscCheckoutActivated?:boolean
  xlayerCheckout?: XLayerCheckoutConfig
  id: string
  name: string
  ownerEmail: string
  website: string
  brandImageUrl: string
  receiptEmails?: ReceiptEmailPreferences
  useCase: string
  checkoutMode: CheckoutMode
  capabilities: Capability[]
  settlementMode: 'usdc' | 'ngn' | 'ugx'
  settlementStatus: 'ready' | 'review_required'
  operationalStatus?: 'active' | 'suspended'
  suspensionReason?: string
  arcAgreementPilot?: { status: 'draft_only' | 'approved' | 'disabled'; maxAgreementUsdc: string; dailyVolumeUsdc: string; maxActiveAgreements: number; maxDurationSeconds: number; updatedAt: string }
  networks: Network[]
  defaultNetwork: Network
  recipients: Partial<Record<Network, string>>
  refundAddress: string
  allowedOrigins: string[]
  webhookUrl: string
  webhookConfigured: boolean
  bankCode: string
  bankName: string
  bankAccountName: string
  bankAccountLast4: string
  bankAccountNumber?: string
  bankVerifiedAt?: string
  keys: Array<{ id: string; name: string; prefix: string; environment?: 'test' | 'live'; createdAt: string; revokedAt?: string; expiresAt?: string; scopes?: string[] }>
  webhookDeliveries?: Array<{ id: string; event: string; status: 'delivered' | 'failed'; responseStatus?: number; attemptedAt: string; error?: string }>
  updatedAt: string
}
type Institution = { code: string; name: string; type?: string }

const NETWORKS: Array<{ key: Network | 'solana'; label: string; note?: string; disabled?: boolean }> = [
  { key: 'base', label: 'Base' },
  { key: 'arc', label: 'Arc', note: 'Mainnet' },
  { key: 'arbitrum', label: 'Arbitrum' },
  { key: 'solana', label: 'Solana' },
  { key: 'ethereum', label: 'Ethereum' },
  { key: 'polygon', label: 'Polygon' },
]

function editableProjectState(project:Project) {
  const fields:Array<keyof Project>=['name','website','brandImageUrl','receiptEmails','useCase','capabilities','settlementMode','networks','defaultNetwork','recipients','refundAddress','allowedOrigins','webhookUrl','acceptedAssets','checkoutDefaultNetwork','bankCode','bankAccountNumber','bankAccountName','bankName','xlayerCheckout','bscCheckout','celoCheckout']
  const receipt={...defaultReceiptEmailSettings,...project.receiptEmails}
  const summary={...defaultBusinessSummaryPreferences,...receipt.businessSummary}
  // Compare visible preferences, not enrollment metadata or omitted defaults.
  const receiptPreferences={supportEmail:receipt.supportEmail,timeZone:receipt.timeZone,businessSummary:{enabled:summary.enabled,frequency:summary.frequency,timeZone:summary.timeZone}}
  return JSON.stringify(fields.map(field=>field==='receiptEmails'?receiptPreferences:project[field]))
}

function fieldClass() {
  return 'h-11 w-full rounded-xl border border-gray-200 bg-gray-50 px-3 text-sm text-gray-950 outline-none transition  focus:bg-white   dark:border-white/10 dark:bg-white/[0.05] dark:text-white  dark:focus:bg-white/[0.07]'
}

export default function DeveloperPortalPage() {
  const { ready, authenticated, getAccessToken, user } = usePrivy()
  const logout = useDeveloperSignOut()
  const institutionAccessToken = useRef(getAccessToken)
  institutionAccessToken.current = getAccessToken
  const loadGeneration = useRef(0)
  const creatingProject = useRef(false)
  const savingProject = useRef(false)
  const [projectSaving,setProjectSaving]=useState(false)
  const [receivingWallets, setReceivingWallets] = useState<Record<string,string>>({})
  const [allProjects, setProjects] = useState<Project[]>([])
  const [builderProfiles,setBuilderProfiles]=useState<BuilderProfile[]>([PERSONAL_PROFILE])
  const [authWaitExpired, setAuthWaitExpired] = useState(false)
  const [params, setParams] = useSearchParams()
  const [activeId, setActiveId] = useState(params.get('project') ?? '')
  const [loadFailed, setLoadFailed] = useState(false)
  const [loading, setLoading] = useState(true)
  const [projectsOwner, setProjectsOwner] = useState<string | undefined>()
  const [busy, setBusy] = useState(false)
  const locationKey=useLocation().key
  const [verificationTarget,setVerificationTarget]=useState<{id:string;key:string;owner:string}|null>(null)
  const verificationDialog=useRef<HTMLDialogElement>(null)
  const saveOnExit=useRef<{save:()=>Promise<boolean>;readonly:boolean}>(null)
  const {theme,toggle}=useTheme()

  const [compact,setCompact]=useState(()=>{try{return localStorage.getItem('hashpaylink:compact-menu')==='1'}catch{return false}})
  const [menuOpen,setMenuOpen]=useState(false)
  useEffect(()=>{setMenuOpen(false)},[params])
  const [verificationDirty,setVerificationDirty]=useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const selectedTab = params.get('section')
  const routeTab: PortalSection = ['app-team','overview','products','activity','marketplace','setup','verification','keys','webhooks','quickstart'].includes(selectedTab ?? '') ? selectedTab as PortalSection : 'overview'
  const tab=routeTab==='verification'?'setup':routeTab
  const sandbox = params.get('environment') === 'test' || (!params.has('environment') && !params.has('project') && !params.has('section'))
  const linkedProfileProject=allProjects.find(p=>p.id===params.get('project'))
  const activeProfileId=linkedProfileProject?projectBuilderProfileId(linkedProfileProject):params.get('profile')??(selectedTab&&!sandbox&&allProjects[0]?projectBuilderProfileId(allProjects[0]):'personal')
  const activeProfile=builderProfiles.find(p=>p.id===activeProfileId)??PERSONAL_PROFILE
  const projects=allProjects.filter(p=>projectBuilderProfileId(p)===activeProfile.id)
  const {confirmDiscard,discardDialog}=useDiscardChanges()
  function applyProfileChoice(id:string,appId?:string,showApps=false) {
    const next=allProjects.find(project=>projectBuilderProfileId(project)===id&&(!appId||project.id===appId))
    setVerificationDirty(false);setDraft(next?{...next,recipients:{...next.recipients},networks:[...next.networks],allowedOrigins:[...next.allowedOrigins]}:null);setWebhookUrl(next?.webhookUrl??'');setNewKey(null);setNewWebhookSecret(null);setCreatingNew(false);setActiveId('');setError('');setNotice('')
    setParams(appId&&next&&!sandbox?{profile:id,environment:'live',project:next.id,section:'setup'}:
      {profile:id,environment:sandbox?'test':'live',section:!sandbox&&showApps?'apps':'home'})
  }
  async function selectProfile(id:string,appId?:string,showApps=false) {
    if(busy||!builderProfiles.some(p=>p.id===id))return false
    if(appId&&(sandbox||!allProjects.some(p=>!p.removal&&p.id===appId&&projectBuilderProfileId(p)===id)))return false
    if(!appId&&!showApps&&id===activeProfile.id)return true
    if(hasUnsavedChanges()&&!await confirmDiscard())return false
    applyProfileChoice(id,appId,showApps);return true
  }
  async function createBusinessProfile(name:string) {
    if(busy)return
    if(hasUnsavedChanges()&&!await confirmDiscard())throw Error('Your current app changes have been kept.')
    const generation=loadGeneration.current
    setBusy(true)
    try{const data=await api('POST',{action:'create-builder-profile',name});if(generation!==loadGeneration.current)return
      if(!data.builderProfile)throw Error('Business profile could not be loaded.')
      loadGeneration.current+=1;setLoading(false)
      setBuilderProfiles(current=>[...current.filter(p=>p.id!==data.builderProfile!.id),data.builderProfile!]);applyProfileChoice(data.builderProfile.id)
    }finally{setBusy(false)}
  }
  async function saveProfileCountry(country:string,fullName?:string){
    if(busy)return
    const generation=loadGeneration.current
    setBusy(true)
    try{const data=await api('POST',{action:'set-builder-country',profileId:activeProfile.id,country,fullName});if(generation!==loadGeneration.current)return
      if(!data.builderProfile)throw Error('Country could not be saved.')
      setBuilderProfiles(current=>current.map(profile=>profile.id===data.builderProfile!.id?data.builderProfile!:profile))
      setProjects(current=>current.map(project=>projectBuilderProfileId(project)===activeProfile.id?{...project,profileCountry:country}:project))
    }finally{setBusy(false)}
  }
  async function switchEnvironment(production:boolean) {
    if (busy || (hasUnsavedChanges() && !await confirmDiscard())) return
    resetProjectDraft();setCreatingNew(false);setNewKey(null);setNewWebhookSecret(null);setError('');setNotice('')
    setParams({environment:production?'live':'test',section:'home',profile:activeProfile.id})
  }
  useEffect(()=>{
    const current=document.querySelector<HTMLElement>('.portal-console .app-settings-nav [aria-current=page]')
    const nav=current?.parentElement
    if(current&&nav&&nav.scrollWidth>nav.clientWidth)nav.scrollLeft+=current.getBoundingClientRect().left-nav.getBoundingClientRect().left-8
  },[tab,activeProfile.id,projects.length])
  const accountView = selectedTab === 'home' || selectedTab === 'businesses' || (!selectedTab && !params.get('project')) ? 'home' : selectedTab === 'apps' ? 'apps' : selectedTab==='team'?'team':null
  const showingApps = accountView === 'apps'
  const greeting=useGreeting(authenticated?user?.id:undefined,!sandbox&&accountView==='home',getAccessToken)
  function openApps() { openAccount('apps') }
  async function openAccount(section:'home'|'apps'|'team') {
    if (busy || (hasUnsavedChanges() && !await confirmDiscard())) return
    resetProjectDraft(); setCreatingNew(false); setNewKey(null); setNewWebhookSecret(null)
    setParams(current => { const next = new URLSearchParams(current); next.set('section', section); next.set('profile',activeProfile.id); next.delete('project'); return next })
  }
  function hasUnsavedChanges() { return Boolean((creatingNew && createForm.name.trim()) || (!sandbox && !accountView && !creatingNew && active && ((verificationDirty) || ((tab==='setup'||tab==='products') && draft?.id===active.id && editableProjectState(draft)!==editableProjectState(active)) || (tab==='webhooks' && webhookUrl !== (active.webhookUrl ?? ''))))) }
  function resetProjectDraft() { setVerificationDirty(false); if (active) { setDraft({...active, recipients:{...active.recipients}, networks:[...active.networks], allowedOrigins:[...active.allowedOrigins]}); setWebhookUrl(active.webhookUrl ?? '') } }
  async function startNewProject(marketplace=false) {
    if (busy || (hasUnsavedChanges() && !await confirmDiscard())) return
    resetProjectDraft()
    setCreateForm({name:'',website:'',useCase:'',checkoutMode:'human',accountType:activeProfile.type,capabilities:[marketplace===true&&activeProfile.type==='business'?'marketplace_payments':'hosted_checkout']})
    setCreatingNew(true); setError(''); setNotice('')
  }
  async function setTab(value: PortalSection) {
    if (busy || value===tab) return
    if(value==='verification' && active && !active.removal && active.accountType!=='individual' && user){
      setVerificationTarget({id:active.id,key:locationKey,owner:user.id})
      return
    }
    const sharedDraft=!verificationDirty && ((tab==='setup'&&value==='products')||(tab==='products'&&value==='setup'))
    if (!sharedDraft && hasUnsavedChanges()) {
      if (!await confirmDiscard()) return
      resetProjectDraft()
    }
    setCreatingNew(false)
    setParams(current => { const next = new URLSearchParams(current); next.set('section', value); if(active) next.set('project',active.id); return next }) }
  async function selectProject(value: string, section:PortalSection='setup') {
    if (busy) return
    const target=projects.find(p=>p.id===value)
    if(section==='verification' && target && !target.removal && target.accountType!=='individual' && user){
      setVerificationTarget({id:value,key:locationKey,owner:user.id})
      return
    }
    if (hasUnsavedChanges() && !await confirmDiscard()) return
    resetProjectDraft(); setNewKey(null); setNewWebhookSecret(null); setActiveId(value); setCreatingNew(false)
    setParams(current => { const next = new URLSearchParams(current); next.set('project', value); next.set('profile',activeProfile.id); next.set('section', projects.find(p=>p.id===value)?.removal?'activity':section); return next })
  }
  function appRemoved(mode:'closed'|'deleted') {
    setVerificationDirty(false);setDraft(null);setNewKey(null);setNewWebhookSecret(null);setCreatingNew(false)
    setProjects(current=>mode==='deleted'?current.filter(p=>p.id!==active?.id):current.map(p=>p.id===active?.id?{...p,removal:{status:'closed',at:new Date().toISOString()},operationalStatus:'suspended'}:p))
    setParams(current=>{const next=new URLSearchParams(current);next.set('section','apps');next.set('profile',activeProfile.id);next.delete('project');return next})
    setNotice(mode==='closed'?'App closed. Its payment history is retained.':'App deleted.');void loadProjects()
  }
  const [creatingNew, setCreatingNew] = useState(false)
  const [newKey, setNewKey] = useState<{ value: string; environment: 'test' | 'live'; projectId: string } | null>(null)
  const [newWebhookSecret, setNewWebhookSecret] = useState<{ value: string; projectId: string } | null>(null)
  const [webhookUrl, setWebhookUrl] = useState('')
  const [keyNames, setKeyNames] = useState({ test: 'Sandbox backend', live: 'Production backend' })
  const [createForm, setCreateForm] = useState<CreateProjectForm>({ name: '', website: '', useCase: '', checkoutMode: 'human', accountType: 'individual', capabilities: ['hosted_checkout'] })
  const [institutions, setInstitutions] = useState<Institution[]>([])
  const [institutionsLoading, setInstitutionsLoading] = useState(false)
  const active = projects.find(project => project.id === activeId) ?? projects[0]
  const [draft, setDraft] = useState<Project | null>(null)

  useEffect(() => {
    if (ready) { setAuthWaitExpired(false); return }
    const timer = window.setTimeout(() => setAuthWaitExpired(true), 8_000)
    return () => window.clearTimeout(timer)
  }, [ready])

  async function api(method: string, body?: Record<string, unknown>) {
    const token = await getAccessToken()
    if (!token) throw new Error('Sign in again to continue.')
    const response = await fetch('/api/developer-projects', {
      signal: AbortSignal.timeout(20000),
      method,
      headers: { authorization: `Bearer ${token}`, ...(body ? { 'content-type': 'application/json' } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
    })
    const data = await response.json().catch(() => undefined) as { ok?: boolean; projects?: Project[]; project?: Project; apiKey?: string; webhookSecret?: string; builderProfiles?:BuilderProfile[];builderProfile?:BuilderProfile;error?: string } | undefined
    if (!response.ok || !data?.ok) throw new Error(data?.error || 'Developer dashboard request failed.')
    return data
  }

  async function loadProjects() {
    const generation = ++loadGeneration.current
    setLoading(true); setLoadFailed(false); setError('')
    try {
      const data = await api('GET')
      if (generation !== loadGeneration.current) return
      const next = data.projects ?? []
      const selected=next.find(p=>p.id===params.get('project'))
      const profile=selected?projectBuilderProfileId(selected):params.get('profile')??(next[0]&&projectBuilderProfileId(next[0]))
      if(!sandbox&&['apps','setup','overview','home'].includes(selectedTab??'home')){
        const visible=selected?[selected]:next.filter(p=>!p.removal&&projectBuilderProfileId(p)===profile).slice(0,3)
        for(const project of visible)primeTotals(user?.id,project.id,getAccessToken)
      }
      setProjects(next)
      setProjectsOwner(user?.id)
      setBuilderProfiles(data.builderProfiles??builderProfilesForProjects(next))
      setActiveId(current => current && next.some(project => project.id === current) ? current : next[0]?.id ?? '')
    } catch (reason) {
      if (generation !== loadGeneration.current) return
      setLoadFailed(true); setError(reason instanceof Error ? reason.message : 'Developer projects could not be loaded.')
    } finally {
      if (generation === loadGeneration.current) setLoading(false)
    }
  }

  useEffect(() => {
    if (!ready || !authenticated) { setBuilderProfiles([PERSONAL_PROFILE]);setProjects([]); setDraft(null); setNewKey(null); setNewWebhookSecret(null); return }
    void loadProjects()
    return () => { loadGeneration.current += 1 }
  }, [ready, authenticated, user?.id]) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    let cancelled=false
    setReceivingWallets({})
    if(ready && authenticated) void (async()=>{
      const token=await getAccessToken(); if(!token)return
      const response=await fetch('/api/developer-projects?resource=receiving-wallets',{headers:{authorization:`Bearer ${token}`},cache:'no-store'})
      const data=await response.json()
      if(!cancelled && response.ok && data.ok)setReceivingWallets(data.wallets ?? {})
    })().catch(()=>{})
    return ()=>{cancelled=true}
  },[ready,authenticated,user?.id])

  useEffect(() => { setDraft(active ? { ...active, recipients: { ...active.recipients }, networks: [...active.networks], allowedOrigins: [...active.allowedOrigins] } : null) }, [active?.id, active?.updatedAt])
  useEffect(() => {
    const frame = window.requestAnimationFrame(() => {
      const content = document.getElementById('developer-content')
      content?.focus({preventScroll:true})
      if (window.matchMedia('(max-width: 1023px)').matches) window.scrollTo({top:0,behavior:'instant'})
    })
    return () => window.cancelAnimationFrame(frame)
  }, [tab, accountView, creatingNew, activeId])
  useEffect(() => { setWebhookUrl(active?.webhookUrl ?? '') }, [active?.id, active?.webhookUrl])
  useEffect(() => { const project = params.get('project'); if (project) { setNewKey(null); setNewWebhookSecret(null); setActiveId(project) } }, [params.get('project')])
  useEffect(() => { setVerificationDirty(false); setNewKey(null); setNewWebhookSecret(null); setError(''); setNotice('') }, [activeId, activeProfile.id])
  useEffect(() => { setCreatingNew(false) }, [activeProfile.id])
  useEffect(() => {
    if (!authenticated || !draft || draft.settlementMode === 'usdc') { setInstitutions([]); return }
    const currency = draft.settlementMode === 'ugx' ? 'UGX' : 'NGN'
    setInstitutions([])
    let cancelled = false
    setInstitutionsLoading(true)
    void institutionAccessToken.current().then(async token => {
      if (!token) throw new Error('Sign in again to load payout institutions.')
      const response = await fetch('/api/developer-projects?resource=institutions&currency='+currency, { headers: { authorization: `Bearer ${token}` }, cache: 'no-store' })
      const data = await response.json().catch(() => undefined) as { ok?: boolean; institutions?: Institution[]; error?: string } | undefined
      if (!response.ok || !data?.ok) throw new Error(data?.error || 'Payout institutions could not be loaded.')
      if (!cancelled) setInstitutions(data.institutions ?? [])
    }).catch(reason => { if (!cancelled) setError(reason instanceof Error ? reason.message : 'Payout institutions could not be loaded.') })
      .finally(() => { if (!cancelled) setInstitutionsLoading(false) })
    return () => { cancelled = true }
  }, [authenticated, draft?.settlementMode, user?.id])

  async function createProject() {
    if (creatingProject.current) return
    creatingProject.current = true
    const generation = loadGeneration.current
    setBusy(true); setError('')
    try {
      const data = await api('POST', { action: 'create', ...createForm, checkoutMode: 'human', accountType:activeProfile.type, builderProfileId:activeProfile.id })
      if (generation !== loadGeneration.current) return
      if (!data.project) throw new Error('Project creation returned no project.')
      setProjects(current => [...current, data.project!])
      setActiveId(data.project.id)
      setParams(current => { const next = new URLSearchParams(current); next.set('project', data.project!.id); next.set('section','setup'); return next })
      setCreatingNew(false)
      setCreateForm({ name: '', website: '', useCase: '', checkoutMode: 'human', accountType: 'individual', capabilities: ['hosted_checkout'] })
      setNotice('Project created. Complete your settings to continue.')
    } catch (reason) { if (generation === loadGeneration.current) setError(reason instanceof Error ? reason.message : 'Project could not be created.') }
    finally { creatingProject.current = false; setBusy(false) }
  }

  async function saveProject(value = draft) {
    if (!value || savingProject.current) return
    savingProject.current=true
    setProjectSaving(true)
    const draft = value
    const generation = loadGeneration.current
    setBusy(true); setError(''); setNotice('')
    try {
      const data = await api('PUT', {
        action: 'configure', projectId: draft.id, name: draft.name, website: draft.website, brandImageUrl: draft.brandImageUrl, receiptEmails:draft.receiptEmails, useCase: draft.useCase,
        checkoutMode: draft.checkoutMode, capabilities: draft.capabilities,
        celoCheckout: draft.checkoutMode==='human'&&draft.capabilities.includes('hosted_checkout')?draft.celoCheckout??null:null,
        bscCheckout: draft.checkoutMode==='human'&&draft.capabilities.includes('hosted_checkout')?draft.bscCheckout??null:null,
        xlayerCheckout: draft.checkoutMode === 'human' && draft.capabilities.includes('hosted_checkout') ? draft.xlayerCheckout ?? null : null,
        acceptedAssets:draft.acceptedAssets,checkoutDefaultNetwork:draft.checkoutDefaultNetwork,settlementMode: draft.settlementMode, networks: draft.networks, defaultNetwork: draft.defaultNetwork,
        arcMainnetChainId: draft.networks.includes('arc') ? 5042 : undefined, recipients: draft.recipients, refundAddress: draft.refundAddress, allowedOrigins: draft.allowedOrigins.length ? draft.allowedOrigins : [draft.website],
        webhookUrl: draft.webhookUrl, bankCode: draft.bankCode, bankName: draft.bankName,
        bankAccountName: draft.bankAccountName, bankAccountNumber: draft.bankAccountNumber ?? '',
      })
      if (generation !== loadGeneration.current) return
      if (!data.project) throw new Error('Project update returned no project.')
      setProjects(current => current.map(project => project.id === data.project!.id ? data.project! : project))
      setDraft({ ...data.project, recipients: {...data.project.recipients}, networks: [...data.project.networks], allowedOrigins: [...data.project.allowedOrigins] })
      setWebhookUrl(data.project.webhookUrl)
      setNotice(data.project.operationalStatus === 'suspended'
        ? 'Configuration saved. The project remains suspended.'
        : data.project.settlementStatus === 'ready' ? 'Project settings saved.' : 'Configuration saved. Setup is still required.')
    } catch (reason) { if(generation===loadGeneration.current)setError(reason instanceof Error && reason.name==='TimeoutError' ? 'Saving took longer than expected. Reload to check whether your changes were saved.' : reason instanceof Error ? reason.message : 'Configuration could not be saved.') }
    finally { savingProject.current=false;setProjectSaving(false);setBusy(false) }
  }

  async function createKey(environment: 'test' | 'live', marketplacePurpose?: 'collection' | 'payout') {
    if (!active) return
    const generation = loadGeneration.current
    setBusy(true); setError(''); setNewKey(null)
    try {
      const data = await api('POST', { action: 'create-key', projectId: active.id, name: keyNames[environment], environment, marketplacePurpose })
      if (generation !== loadGeneration.current) return
      setNewKey(data.apiKey ? { value: data.apiKey, environment, projectId: active.id } : null)
      await loadProjects()
    } catch (reason) { setError(reason instanceof Error ? reason.message : 'API key could not be created.') }
    finally { setBusy(false) }
  }

  async function revokeKey(keyId: string) {
    if (!active) return
    const generation = loadGeneration.current
    setBusy(true); setError('')
    try { await api('POST', { action: 'revoke-key', projectId: active.id, keyId }); if (generation !== loadGeneration.current) return; await loadProjects() }
    catch (reason) { setError(reason instanceof Error ? reason.message : 'API key could not be revoked.') }
    finally { setBusy(false) }
  }

  async function rotateWebhookSecret() {
    if (!active) return
    const generation = loadGeneration.current
    setBusy(true); setError(''); setNewWebhookSecret(null)
    try {
      const data = await api('POST', { action: 'rotate-webhook-secret', projectId: active.id })
      if (generation !== loadGeneration.current) return
      setNewWebhookSecret(data.webhookSecret ? { value: data.webhookSecret, projectId: active.id } : null)
      await loadProjects()
    } catch (reason) { setError(reason instanceof Error ? reason.message : 'Webhook secret could not be created.') }
    finally { setBusy(false) }
  }

  if (!ready) return <PortalLoading delayed={authWaitExpired} />

  if (!authenticated) {
    return (
      <main id="developer-content" tabIndex={-1} className="developer-signin mx-auto flex min-h-dvh w-full max-w-6xl items-center justify-center px-3 pb-8 pt-16 sm:px-5 sm:pb-16 sm:pt-20">
        <button type="button" className="absolute right-3 top-2 grid h-11 w-11 place-items-center rounded-full text-gray-600 hover:bg-gray-200 focus-visible:outline-blue-600 dark:text-gray-300 dark:hover:bg-white/10 sm:right-6 sm:top-4" onClick={toggle} aria-label={theme==='dark'?'Switch to light theme':'Switch to dark theme'}>{theme==='dark'?<Sun size={19}/>:<Moon size={19}/>}</button>
        <section className="relative grid w-full min-w-0 max-w-md overflow-hidden rounded-3xl border border-gray-200 bg-white shadow-sm dark:border-white/10 dark:bg-[#101114] lg:max-w-none lg:grid-cols-[1.05fr_.95fr] lg:rounded-[2rem] lg:shadow-[0_32px_100px_rgba(15,23,42,.12)]">
          <div className="px-5 pt-5 sm:px-10 sm:pt-8 lg:bg-[#050609] lg:p-12 lg:text-white">
            <div className="flex min-h-11 items-center gap-2 text-base font-semibold">
              <img src="/hash-logo-transparent.png" alt="" className="h-8 w-8 object-contain dark:invert lg:invert"/>
              Hash PayLink
            </div>
            <div className="hidden lg:block">
              <p className="mt-16 text-xs font-bold uppercase tracking-[0.24em] text-blue-300">Developer platform</p>
              <p className="mt-4 max-w-lg text-5xl font-semibold leading-[1.2] tracking-normal">One API for payments your users understand.</p>
              <p className="mt-5 max-w-lg text-sm leading-6 text-white/70">Configure settlement once. Create secure hosted checkouts from your backend and verify every payment before fulfillment.</p>
            </div>
          </div>
          <div className="flex min-w-0 flex-col justify-center px-5 pb-8 pt-6 sm:px-10 sm:pb-10 lg:p-12 lg:pt-16">
            <div className="signin-intro">
              <span className="mb-5 hidden h-12 w-12 items-center justify-center rounded-2xl bg-blue-50 text-blue-600 dark:bg-blue-400/10 dark:text-blue-300 lg:flex"><KeyRound size={20}/></span>
              <h1 className="text-2xl font-semibold leading-[1.3]">{params.get('continueOnPhone')==='1'?'Continue verification':'Developer sign in'}</h1>
              <p className="mt-2 text-sm leading-6 text-gray-600 dark:text-gray-300">{params.get('continueOnPhone')==='1'?'Use the same email address you used on your computer to continue your identity check.':'Manage your apps, payments and API keys.'}</p>
            </div>
            <div className="mt-6"><PocketEmailLogin context="developer" /></div>
          </div>
        </section>
      </main>
    )
  }

  if ((loading && !projects.length)||(projectsOwner!==user?.id&&!loadFailed)) return <PortalLoading />

  if (loadFailed && (!projects.length||projectsOwner!==user?.id) && params.get('continueOnPhone') !== '1') return <main className="mx-auto max-w-xl px-4 py-16"><h1 className="text-2xl font-semibold">Projects could not be loaded</h1><Message tone="error">{error}</Message><button type="button" disabled={loading} onClick={() => void loadProjects()} className="developer-primary mt-6">Try again</button></main>

  // A phone continuation must never fall back to another app or previous account's data.
  if (params.get('continueOnPhone') === '1' && routeTab === 'verification') {
    if (loadFailed) return <main className="mx-auto max-w-xl px-4 py-16"><h1 className="text-2xl font-semibold">Verification could not load</h1><p className="mt-3 text-sm text-gray-500">We could not check this link. Please try again.</p><button type="button" onClick={()=>void loadProjects()} className="developer-primary mt-6">Try again</button></main>
    if (loading || projectsOwner !== user?.id) return <PortalLoading />
    const requested = allProjects.find(project => project.id === params.get('project'))
    if (!requested || requested.removal || requested.accountType !== 'individual') return <main className="mx-auto max-w-xl px-4 py-16"><h1 className="text-2xl font-semibold">Check your account or verification link</h1><p className="mt-3 text-sm leading-6 text-gray-500">Use the same account as on your computer. If you are already using it, open Personal verification there and create a new phone link.</p><button type="button" onClick={()=>void logout()} className="developer-primary mt-6">Change account</button><Link to="/" className="mt-4 block text-sm font-semibold">Back to dashboard</Link></main>
  }



  const verificationProject=routeTab==='verification'?active:verificationTarget?.key===locationKey&&verificationTarget.owner===user?.id?projects.find(p=>p.id===verificationTarget.id):undefined
  let verificationLayer=null
  if (verificationProject && !verificationProject.removal && !sandbox && !creatingNew) {
    const active=verificationProject
    const exitVerification = async () => {
      if (busy) return
      if (saveOnExit.current && !await saveOnExit.current.save()) {
        verificationDialog.current?.close()
        return
      }
      verificationDialog.current?.close()
      setVerificationTarget(null)
      if(active.accountType==='individual')void loadProjects()
      if(routeTab==='verification')setParams({section:'setup', environment:'live', project:active.id, profile:activeProfile.id},{replace:true})
    }
    const requestExit=()=>{
      if(busy)return
      if(saveOnExit.current?.readonly||(active.accountType==='individual'&&active.personalKycVerified))void exitVerification()
      else verificationDialog.current?.showModal()
    }
    verificationLayer=<VerificationOverlay key={active.id} personal={active.accountType==='individual'} close={requestExit}>
        <button type="button" disabled={busy} aria-label="Close verification" className="verification-close widget-close" onClick={requestExit}><X size={19}/></button>
        <dialog ref={verificationDialog} aria-labelledby="exit-title" aria-describedby="exit-copy" className="verification-exit" onCancel={event=>{if(busy)event.preventDefault()}}>
          <div className="flex items-center justify-between gap-3">
            <h2 id="exit-title" className="text-xl font-semibold">Cancel verification?</h2>
            <button className="verification-close" type="button" disabled={busy} aria-label="Close dialog" onClick={()=>verificationDialog.current?.close()}><X size={18}/></button>
          </div>
          <p id="exit-copy" className="mb-6 mt-2 text-sm leading-6 text-gray-500 dark:text-gray-300">{active.accountType==='individual'?'Completed checks are saved. You may need to retake unfinished photos when you return.':'We will save your progress. You can return here to finish business verification.'}</p>
          <div className="grid gap-3 border-t border-gray-200 pt-5 sm:grid-cols-2 dark:border-white/10">
            <button className="min-h-11 rounded-full border text-sm font-medium" disabled={busy} onClick={()=>void exitVerification()}>{busy?'Saving...':'Leave for now'}</button>
            <button className="developer-primary" disabled={busy} onClick={()=>verificationDialog.current?.close()}>Continue verification</button>
          </div>
        </dialog>
      {active.accountType === 'individual'
        ? <section className="mx-auto max-w-2xl rounded-3xl bg-white p-5 sm:p-10 dark:bg-[#101114]">
          {!builderProfileReady(activeProfile)&&!(active.personalKycVerified&&(!active.verificationBeforeLive||active.profileCountry))&&params.get('continueOnPhone')!=='1'
            ? <BuilderCountryPanel key={activeProfile.id} profile={activeProfile} busy={busy} onSave={saveProfileCountry}/>
            : <PersonalVerificationPanel/>}
          </section>
        : <BusinessVerificationPanel marketplace={active.capabilities.includes('marketplace_payments')} onDone={requestExit} exitRef={saveOnExit} key={active.id} profileCountry={activeProfile.country} projectId={active.id} onDirty={()=>{}} onBusy={setBusy} onChanged={()=>void loadProjects()}/>}
    </VerificationOverlay>
  }
  const appTabs = [
    ['setup','Settings',Settings2],['activity','Payment history',Clock3],['products','Payment options',CreditCard],
    ['marketplace','Marketplace',Store],['keys','API keys',KeyRound],['webhooks','Webhooks',Webhook],
    ['app-team','Team',UsersRound],['verification',active?.accountType==='individual'?'Identity verification':'Business verification',VerificationIcon]
  ] as const
  return (
    <main className={cn("portal-console min-h-dvh w-full lg:grid lg:grid-cols-[248px_minmax(0,1fr)]",compact&&"menu-compact",menuOpen&&"menu-open")}>
      <aside className="flex flex-col border-b lg:sticky lg:top-0 lg:h-dvh lg:overflow-y-auto lg:border-b-0 lg:border-r">
        <div className="rail-brand"><a href="/" aria-label="Hash PayLink home" onClick={e=>{e.preventDefault();void openAccount('home')}}><img src="/hash-logo-transparent.png" alt="" className="h-7 w-7 dark:invert"/><span>Hash PayLink</span></a>
        <button type="button" className="menu-fold hidden lg:flex" aria-label={compact?'Expand menu':'Collapse menu'} aria-expanded={!compact} onClick={()=>{
          try{localStorage.setItem('hashpaylink:compact-menu',compact?'0':'1')}catch{}
          setCompact(!compact)
        }}>{compact?<ChevronsRight size={18}/>:<ChevronsLeft size={18}/>}</button>
        <button type="button" className="flex min-h-11 items-center gap-2 px-3 text-sm font-medium lg:hidden" aria-expanded={menuOpen} onClick={()=>setMenuOpen(!menuOpen)}>{menuOpen?<X size={18}/>:<Menu size={18}/>}Menu</button></div>
        {sandbox && <nav aria-label="Sandbox navigation" className="account-navigation"><a title={compact?"Sandbox":undefined} href="#developer-content" aria-current="page"><Home size={17}/><span>Sandbox</span></a><a title={compact?"Docs":undefined} href="https://docs.hashpaylink.com/docs/getting-started" target="_blank" rel="noopener noreferrer"><BookOpen size={17}/><span>Docs</span></a></nav>}
        {!sandbox && <>
        <nav aria-label="Account navigation" className="account-navigation">
          <button title={compact?"Home":undefined} disabled={busy} onClick={()=>openAccount('home')} aria-current={accountView==='home'&&!creatingNew?'page':undefined}><Home size={17}/><span>Home</span></button>
          <div className="flex items-center"><button title={compact?"Apps":undefined} disabled={busy} onClick={openApps} aria-current={showingApps||(!accountView&&!!active)?'page':undefined} className="flex-1"><LayoutDashboard size={17}/><span>Apps</span></button></div>
          <button title={compact?"Team invitations":undefined} aria-current={accountView==='team'?'page':undefined} disabled={busy} onClick={()=>openAccount('team')}><UserRound size={17}/><span>Team invitations</span></button>
          <a title={compact?"Docs":undefined} href="https://docs.hashpaylink.com" target="_blank" rel="noopener noreferrer"><BookOpen size={17}/><span>Docs</span></a>
        </nav>
        </>}
        <div className="mt-6 border-t border-gray-200 pt-4 dark:border-white/10 lg:mt-auto lg:pt-5">
          <button type="button" role="switch" aria-label="Production" aria-checked={!sandbox} disabled={busy} onClick={()=>switchEnvironment(sandbox)} className="flex min-h-11 w-full items-center justify-between gap-3 rounded-lg px-3 text-sm font-medium">
            <span className="env-label">Production</span><span aria-hidden="true" className={cn('flex h-6 w-10 items-center rounded-full p-1 transition',sandbox?'bg-gray-300 dark:bg-gray-700':'bg-blue-600')}><span className={cn('h-4 w-4 rounded-full bg-white shadow-sm transition-transform',!sandbox&&'translate-x-4')}/></span>
          </button><p className="mt-1 px-3 text-xs text-gray-500">{sandbox?'Sandbox · No real money':'Production · Real payments'}</p>
        </div>
      </aside>
      <div className="min-w-0 px-5 py-7 sm:px-9 sm:py-10 lg:px-12">
        <div className="workspace-tools">{!accountView && !creatingNew && active && <button type="button" onClick={openApps} disabled={busy} className="inline-flex min-h-11 items-center gap-2 rounded-lg text-sm font-medium text-gray-500 transition hover:text-gray-950    dark:hover:text-white" aria-label="Back to apps"><ArrowLeft size={16}/>Apps</button>}
          <div className="ml-auto flex items-center"><AccountMenu inline onLogout={logout} profileSwitcher={<ProfileSwitcher apps={sandbox?undefined:allProjects.filter(p=>!p.removal).map(p=>({id:p.id,name:p.name,profile:projectBuilderProfileId(p),verified:verifiedLabel(p)}))} profiles={builderProfiles} active={activeProfile} disabled={busy} onSelect={selectProfile} onCreate={createBusinessProfile}/>}/>
          <button type="button" className="flex h-11 w-11 items-center justify-center" onClick={toggle} aria-label={theme==='dark'?'Switch to light theme':'Switch to dark theme'}>{theme==='dark'?<Sun size={18}/>:<Moon size={18}/>}</button></div></div>
        {!sandbox&&!accountView&&!creatingNew&&active&&!active.removal&&<>
          <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
            <div className="flex min-w-0 items-center gap-2"><h1 className="truncate text-2xl font-semibold">{active.name}</h1><VerifiedMark size={22} label={verifiedLabel(active)}/></div>
          </div>
          {active.accountType!=='individual'&&<p className="mb-4 text-sm text-gray-500">{active.capabilities.includes('marketplace_payments')?active.capabilities.length===1?'Marketplace':'Merchant and Marketplace':'Merchant'}</p>}
          {(tab==='setup'||tab==='overview')&&<AppTotals key={active.id} projectId={active.id}/>}
          <nav className="app-settings-nav" aria-label="App settings">
            {appTabs.filter(([value])=>value!=='marketplace'||active.capabilities.includes('marketplace_payments')||active.accountType==='individual').map(([value,label,Icon])=><button type="button" key={value} disabled={busy} onClick={()=>void setTab(value)}
              aria-current={(tab===value)?'page':undefined}>{value==='verification'?<VerificationIcon size={18} approved={!!verifiedLabel(active)}/>:<Icon size={16}/>}{label}</button>)}
          </nav>
        </>}
        {!sandbox&&!accountView&&!creatingNew&&active&&!active.removal&&tab==='setup'&&active.verificationBeforeLive&&
          (active.accountType==='individual'?!active.personalKycVerified||!active.profileCountry:active.businessVerification?.status!=='approved')&&
          <div className="account-notice mb-6">
            {active.businessVerification?.status==='submitted'?<Clock3 size={17}/>:<VerificationIcon size={18}/>}
            <p>{active.businessVerification?.status==='submitted'?'Your business verification is under review.':active.accountType==='individual'?'Verify your identity to start accepting live payments.':'Complete business verification to start accepting live payments.'}</p>
            <button disabled={busy} onClick={()=>void setTab('verification')}>{active.businessVerification?.status==='submitted'?'View verification':'Start verification'}<ArrowRight size={14}/></button>
          </div>}
        <section id="developer-content" tabIndex={-1} className={cn("min-w-0 outline-none",!sandbox&&!creatingNew&&(showingApps||(!accountView&&!projects.length))?"mx-auto w-full":null,accountView==='home'||tab==='activity'?'max-w-[1120px]':'max-w-4xl')}>
          {accountView==='team'?<ProjectTeam key={user?.id}/>:sandbox ? <SandboxPanel key={(user?.id??'')+':'+activeProfile.id} profileId={activeProfile.id}/> : creatingNew
            ? <CreateProjectCard profileName={activeProfile.needsSetup?activeProfile.legacyAppName||"Business":activeProfile.name} form={createForm} setForm={setCreateForm} busy={busy} error={error} onCreate={createProject} onCancel={async () => {if(!hasUnsavedChanges() || await confirmDiscard())setCreatingNew(false)}} embedded />
            : accountView==='home' ? <AccountHome greeting={greeting} key={activeProfile.id} apps={projects} onOpen={selectProject} onCreate={()=>startNewProject()} onApps={openApps}/> : showingApps || !projects.length ? <AppsPanel workspace={activeProfile.type==='individual'?'Personal':activeProfile.needsSetup?activeProfile.legacyAppName||'Business':activeProfile.name} key={activeProfile.id} business={activeProfile.type==='business'} apps={projects} onOpen={selectProject} onCreate={startNewProject} disabled={busy}/> : active?.removal ? <><h1 className="text-2xl font-semibold">{active.name}</h1><p className="mb-8 mt-2 text-sm text-gray-500">Closed app. Payment history is retained for your records.</p><PaymentActivityPanel key={active.id} projectId={active.id}/></> : <>
              {active && tab==='app-team' && <ProjectTeam appId={active.id} key={active.id}/>}
      {active && tab === 'overview' && <OverviewPanel project={active} onNavigate={setTab} />}

              {active && tab === 'marketplace' && <div key={(user?.id??'')+':'+active.id} className="space-y-8"><MarketplaceAccessRequest projectId={active.id}/><MarketplaceBalancesPanel projectId={active.id} /></div>}
              {active && tab === 'activity' && <PaymentActivityPanel key={active.id} projectId={active.id} />}
              {active && draft?.id===active.id && (tab==='setup'||tab==='products') && <><SetupPanel payments={tab==='products'} onNavigate={setTab} key={active.id+tab} dirty={editableProjectState(draft)!==editableProjectState(active)} saving={projectSaving} onWalletsReady={setReceivingWallets} onWalletBusy={setBusy} error={error} notice={notice} receivingWallets={receivingWallets} draft={draft} setDraft={setDraft} institutions={institutions} institutionsLoading={institutionsLoading} busy={busy} onSave={() => void saveProject()} />{tab==='setup'&&<>
                <button className="mt-6 min-h-11 text-sm font-medium text-blue-600 dark:text-blue-300" onClick={()=>void setTab('overview')}>View setup checklist</button>
                <RemoveAppPanel key={active.id+':remove'} projectId={active.id} name={active.name} dirty={hasUnsavedChanges()} onBusy={setBusy} onRemoved={appRemoved}/></>}</>}
              {active && tab === 'keys' && <><ConnectAgent app={active}/><button className="mb-4 min-h-11 text-sm font-medium text-blue-600 dark:text-blue-300" onClick={()=>void setTab('quickstart')}>View integration guide</button><KeysPanel key={active.id} onNavigate={setTab} project={active} keyNames={keyNames} setKeyNames={setKeyNames} newKey={newKey?.projectId === active.id ? newKey : null} busy={busy} onCreate={createKey} onRevoke={revokeKey} /></>}
              {active && draft?.id===active.id && tab === 'webhooks' && <WebhookPanel saving={projectSaving} draft={{ ...active, webhookUrl }} setDraft={value => setWebhookUrl(value.webhookUrl)} newSecret={newWebhookSecret?.projectId === active.id ? newWebhookSecret.value : ''} busy={busy} onSave={() => void saveProject({ ...active, webhookUrl })} onRotate={rotateWebhookSecret} savedUrl={active.webhookUrl} />}
              {active && tab === 'quickstart' && <><ConnectAgent app={active}/><QuickstartPanel project={active} /><details className="mt-8 border-t border-gray-200 pt-5 dark:border-white/10"><summary className="cursor-pointer text-sm font-medium">Advanced CLI setup</summary><CliGuide projectId={active.id} /></details></>}
            </>}
          {!creatingNew && tab !== 'setup' && tab !== 'products' && error && <Message tone="error">{error}</Message>}
          {tab !== 'setup' && tab !== 'products' && notice && <Message tone="success">{notice}</Message>}
        </section>
      </div>
      {discardDialog}
      {verificationLayer}
    </main>
  )
}

function VerificationOverlay({children,close,personal}:{children:ReactNode;close:()=>void;personal:boolean}){
  const dialog=useRef<HTMLDialogElement>(null)
  useLayoutEffect(()=>{
    const modal=dialog.current
    const previous=document.activeElement
    const y=window.scrollY
    const overflow=document.documentElement.style.overflow
    document.documentElement.style.overflow='hidden'
    modal?.showModal()
    return ()=>{
      modal?.close()
      document.documentElement.style.overflow=overflow
      if(previous instanceof HTMLElement)previous.focus({preventScroll:true})
      window.scrollTo({top:y,behavior:'instant'})
    }
  },[])
  // The camera SDK mounts its own frame on document.body, outside the React tree.
  if(personal)return <div className="verification-page verification-widget personal-widget" role="dialog" aria-modal="true" aria-label="Personal verification">{children}</div>
  return <dialog ref={dialog} aria-label="Business verification" className="verification-page verification-widget" onCancel={event=>{event.preventDefault();close()}}>{children}</dialog>
}

function CapabilityPicker({ business,checkoutMode, value, onChange }: {business:boolean; checkoutMode: CheckoutMode; value: Capability[]; onChange: (value: Capability[]) => void }) {
  return <ProductPicker category={!business?undefined:!value.includes('marketplace_payments')?'Merchant':value.length===1?'Marketplace':undefined} mode={checkoutMode} value={value} onChange={onChange}/>
}

function SetupPanel({ payments,onNavigate,dirty, saving, onWalletsReady, onWalletBusy, receivingWallets, draft, setDraft, institutions, institutionsLoading, busy, onSave, error, notice }: { payments:boolean; onNavigate:(tab:PortalSection)=>void; dirty:boolean; saving:boolean; onWalletsReady:(wallets:Record<string,string>)=>void; onWalletBusy:(busy:boolean)=>void; receivingWallets: Record<string,string>; draft: Project; setDraft: (project: Project) => void; institutions: Institution[]; institutionsLoading: boolean; busy: boolean; onSave: () => void; error?:string; notice?:string }) {
  const [settingsError, setSettingsError] = useState('')

  function submitSettings() {
    let message = ''
    if (draft.name.trim().length < 2) message = 'Enter your project name.'
    try { if (new URL(draft.website).protocol !== 'https:') throw new Error() } catch { message = 'Enter your website starting with https://.' }
    if (!message && draft.useCase.trim().length < 20) message = 'Describe your business in at least 20 characters.'
    setSettingsError(message)
    if (message) return
    if (!payments && draft.settlementStatus !== 'ready') onNavigate('products')
    else onSave()
  }
  const bankAccountNumber = draft.bankAccountNumber ?? ''
  const localSettlement = draft.settlementMode !== 'usdc'
  const mobileMoney = draft.settlementMode === 'ugx'
  const routingRequired = needsSettlementRouting(draft.capabilities)
  const agreementOnly = draft.capabilities.includes('arc_agreements') && !draft.capabilities.some(capability=>['hosted_checkout','polymarket_funding'].includes(capability))
  const supportedNetworks = developerProductNetworks(draft.checkoutMode, draft.capabilities)
  const unsupportedNetworks = draft.networks.some(network => !supportedNetworks.includes(network))
  function updateProducts(capabilities: Capability[]) {
    const supported = developerProductNetworks(draft.checkoutMode, capabilities)
    let networks = draft.networks.filter(network => supported.includes(network))
    if (!networks.length) networks = [...supported]
    const onlyAgreements = !capabilities.includes('hosted_checkout')
    setDraft({ ...draft, capabilities, networks, ...(onlyAgreements ? { settlementMode: 'usdc' as const } : {}), defaultNetwork: networks.includes(draft.defaultNetwork) ? draft.defaultNetwork : networks[0] ?? 'arc' })
  }
  function toggleNetwork(network: Network) {
    const selected = draft.networks.includes(network)
    const networks = selected ? draft.networks.filter(item => item !== network) : [...draft.networks, network]
    if (!networks.length) return
    setDraft({ ...draft, networks, recipients: draft.recipients, defaultNetwork: networks.includes(draft.defaultNetwork) ? draft.defaultNetwork : networks[0] })
  }
  return <fieldset disabled={busy} className="min-w-0">
    {!payments ? <div className="app-preferences">
    <section>
    <div className="mt-7 grid gap-4 sm:grid-cols-2">
      <Field label="Project name"><input className={fieldClass()} value={draft.name} onChange={event => setDraft({ ...draft, name: event.target.value })} /></Field>
      <Field label="Website"><input className={fieldClass()} value={draft.website} onChange={event => setDraft({ ...draft, website: event.target.value })} /></Field>
    </div>
    <Field label="What customers pay for" className="mt-4"><textarea className={cn(fieldClass(), 'h-24 resize-none py-3')} value={draft.useCase} onChange={event => setDraft({ ...draft, useCase: event.target.value })} /></Field>


    <details className="mt-6 border-t border-gray-200 pt-4 dark:border-white/10"><summary className="cursor-pointer text-sm font-medium">Advanced settings</summary>
      <ProjectIdCard value={draft.id}/>
      <Field label="Allowed return origin" className="mt-4"><input className={fieldClass()} value={draft.allowedOrigins[0] ?? draft.website} onChange={event=>setDraft({...draft,allowedOrigins:[event.target.value]})} placeholder="https://yourapp.com"/></Field>
    </details></section>
    <section><h2>Branding</h2>
    <div className="mt-4">
      <div className="flex items-start gap-3">
        <span className="flex h-12 w-12 shrink-0 items-center justify-center overflow-hidden rounded-xl border border-gray-200 bg-white dark:border-white/10">
          <img
            src={draft.brandImageUrl || '/hash-logo-transparent.png'}
            alt="Checkout brand mark preview"
            className={cn('h-8 w-8 object-contain', !draft.brandImageUrl && 'invert dark:invert-0')}
            onError={event => {
              if (event.currentTarget.getAttribute('src') === '/hash-logo-transparent.png') { event.currentTarget.style.visibility = 'hidden'; return }
              event.currentTarget.onerror = null
              event.currentTarget.src = '/hash-logo-transparent.png'
              event.currentTarget.className = 'h-8 w-8 object-contain invert dark:invert-0'
            }}
          />
        </span>
        <div className="min-w-0 flex-1">
          <p className="text-xs font-semibold text-gray-900 dark:text-white">Checkout brand mark</p>
          <p className="mt-1 text-sm leading-5 text-gray-500 dark:text-gray-400">Use a square 512 × 512 PNG or WebP with space around your logo. JPG is also accepted. It appears on checkout, receipts and Pocket activity, including at small sizes. Use a public HTTPS URL on the same origin as your website. If the image cannot load, Pocket shows your business’s first letter.</p>
        </div>
      </div>
      <Field label="Brand mark URL" className="mt-3"><input className={fieldClass()} value={draft.brandImageUrl} onChange={event => setDraft({ ...draft, brandImageUrl: event.target.value })} placeholder="https://yourplatform.com/brand/mark.png" /></Field>
    </div>

    </section>
    <ReceiptEmailSettings value={draft.receiptEmails} onChange={receiptEmails=>setDraft({...draft,receiptEmails})} eligible={draft.checkoutMode==='human'&&draft.capabilities.some(cap=>['hosted_checkout','marketplace_payments'].includes(cap))}/>
    </div> : <div className="app-preferences">
    <section>
    {draft.checkoutMode === 'agentic' && draft.networks.some(network => !isAgentCheckoutNetwork(network)) && <div role="alert" className="mb-4 rounded-xl border border-amber-300 p-4 text-sm">Agent checkout now supports Base and Arc only. Remove unsupported routes, then save your settings. <button type="button" className="ml-2 underline" onClick={() => { const networks = draft.networks.filter(isAgentCheckoutNetwork); if (!networks.length) networks.push('base'); setDraft({ ...draft, networks, defaultNetwork: networks.includes(draft.defaultNetwork as 'base' | 'arc') ? draft.defaultNetwork : networks[0] }) }}>Remove unsupported networks</button></div>}
    {unsupportedNetworks && <div role="alert" className="mb-4 rounded-xl border border-amber-300 p-4 text-sm">Some saved networks do not support the selected products. <button type="button" className="ml-2 underline" onClick={() => updateProducts(draft.capabilities)}>Use supported networks</button></div>}
    <CapabilityPicker business={draft.accountType!=='individual'} checkoutMode={draft.checkoutMode} value={draft.capabilities} onChange={updateProducts} />
    </section>
    <section><h2>Receiving accounts</h2>
    {draft.profileCountry==='NG'&&draft.accountType==='business'&&draft.checkoutMode==='human'&&<p className="mt-3 text-sm text-gray-500">Order currency: NGN. Customers pay in stablecoins; your receiving currency is configured below.</p>}
    {draft.settlementMode!=='ugx' && <EnablePocketWallets wallets={receivingWallets} onReady={onWalletsReady} onBusy={onWalletBusy}/>}
    {routingRequired && <><div className="mt-7">
      <p className="text-xs font-semibold text-gray-600 dark:text-gray-300">{localSettlement ? 'Checkout settlement' : 'Receive payments as'}</p>
      {draft.checkoutMode === 'agentic' || !draft.capabilities.includes('hosted_checkout')
        ? <div className="mt-2 rounded-xl bg-gray-100 px-3 py-3 text-xs font-semibold text-gray-700 dark:bg-white/[0.05] dark:text-gray-200">Receive USDC</div>
        : <div className="mt-2 grid grid-cols-1 gap-2 rounded-2xl bg-gray-100 p-1 sm:grid-cols-3 dark:bg-white/[0.05]">
          {[['usdc', 'Stablecoins'], ['ngn', 'Stablecoins + cash'], ['ugx', 'Uganda mobile money']] .map(([value, label]) => <button key={value} type="button" disabled={value==='ugx'} onClick={() => {if(value==='ugx'||value===draft.settlementMode)return;setDraft({ ...draft, settlementMode: value as Project['settlementMode'] })}} className={cn('rounded-xl px-3 py-2.5 text-xs font-semibold transition disabled:cursor-not-allowed disabled:opacity-60', draft.settlementMode === value ? 'bg-white text-gray-950 shadow-sm dark:bg-white/10 dark:text-white' : 'text-gray-500 dark:text-gray-400')}>{label}{value==='ugx' && <span className="ml-2 text-[10px]">Coming soon</span>}</button>)}
        </div>}


    {draft.capabilities.includes('marketplace_payments')&&<p className="mt-3 text-xs leading-5 text-gray-500">Minimum received after fees for a Base wallet is <PortalAmount currency="USDC" amount={MARKETPLACE_WITHDRAWAL_MINIMUMS.wallet.amount}/>. Bank payouts require <PortalAmount currency="USDC" amount={MARKETPLACE_WITHDRAWAL_MINIMUMS.bank.amount}/> before conversion to naira. Check Marketplace for payout availability.</p>}
    {draft.checkoutMode==='human'&&draft.capabilities.includes('hosted_checkout')&&<p className="mt-3 text-xs leading-5 text-gray-500">Local settlement: Nigeria, subject to verification. Uganda and Kenya: Coming soon.</p>}
    {localSettlement && <p className="mt-2 rounded-xl border border-blue-200 bg-blue-50 px-3 py-2 text-xs leading-5 text-blue-800 dark:border-blue-400/20 dark:bg-blue-400/10 dark:text-blue-200">{mobileMoney ? 'Uganda settlement is coming soon. New UGX checkouts are unavailable; existing payments remain tracked.' : 'Stablecoin payments go to your saved receiving wallets. Cash balance payments go to your Nigerian bank account.'} Delivery is confirmed before checkout is marked paid.</p>}
    </div>

    <div className="mt-7">
      <p className="text-xs font-semibold text-gray-600 dark:text-gray-300">{agreementOnly ? 'Arc agreement settlement' : 'Payer networks'}</p>
      <div className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-4">
        {NETWORKS.filter(network => supportedNetworks.includes(network.key)).map(network => {
          const active = draft.networks.includes(network.key)
          const disabled = network.disabled
          return <button key={network.key} type="button" disabled={disabled} onClick={() => toggleNetwork(network.key)} className={cn('flex min-h-12 items-center justify-center gap-1.5 rounded-xl border px-2 text-xs font-semibold transition', active ? 'border-blue-500 bg-blue-50 text-blue-700 ring-2 ring-blue-500/10 dark:bg-blue-400/15 dark:text-blue-200' : 'border-gray-200 text-gray-500 hover:border-blue-300 hover:bg-blue-50/60 dark:border-white/10 dark:text-gray-400 dark:hover:bg-blue-400/10', disabled && 'cursor-not-allowed opacity-45')}><AssetMark chain name={network.key}/>{network.label}{network.note && <span className="text-xs font-black uppercase opacity-70">{network.note}</span>}</button>
        })}
      </div>
    </div>

    {draft.capabilities.includes('arc_agreements') && <p className="mt-3 text-sm leading-6 text-gray-500">Arc agreements use USDC on Arc Mainnet.{draft.checkoutMode === 'human' && ' X Layer agreements and Swap use the networks selected in their own sections above.'}</p>}
    <div className="mt-5 space-y-3">
      {localSettlement&&<p className="text-xs leading-5 text-gray-500">Add a receiving wallet for each stablecoin network you want to offer. Cash balance payments use the bank account below.</p>}
      {NETWORKS.filter(option=>draft.networks.includes(option.key)&&supportedNetworks.includes(option.key)).map(({key:network}) => <section key={network} className="rounded-2xl border border-gray-200 p-4 dark:border-white/10"><h3 className="mb-3 flex items-center gap-2 text-sm font-semibold"><AssetMark chain name={network}/>{network === 'arc' ? 'Arc' : network[0].toUpperCase() + network.slice(1)}</h3><p className="mb-2 text-xs text-gray-500">Accepted stablecoins</p>
        <div className="mb-3 flex flex-wrap gap-2">{CHECKOUT_ACCEPTANCE[network].map(asset=>{const selected=acceptedCheckoutAssets(network,draft.acceptedAssets),checked=selected.includes(asset);return <label key={asset} className="flex min-h-10 items-center gap-2 rounded-xl border border-gray-200 px-3 text-sm dark:border-white/10"><input type="checkbox" aria-label={'Accept '+asset+' on '+network} checked={checked} disabled={checked&&selected.length===1} onChange={()=>setDraft({...draft,acceptedAssets:{...draft.acceptedAssets,[network]:checked?selected.filter(value=>value!==asset):[...selected,asset]}})}/><AssetMark name={asset}/>{asset}</label>})}</div>
        <Field label={`${network === 'arc' ? 'Arc' : network[0].toUpperCase() + network.slice(1)} receiving address`}><input className={fieldClass()} value={draft.recipients[network] ?? ''} onChange={event => setDraft({ ...draft, recipients: { ...draft.recipients, [network]: event.target.value } })} placeholder={network === 'solana' ? 'Solana wallet address' : '0x...'} /></Field>
      <PocketReceivingWallet network={network} address={receivingWallets[network]} selected={draft.recipients[network]} business={draft.accountType!=='individual'} onSelect={()=>setDraft({...draft,recipients:{...draft.recipients,[network]:receivingWallets[network]}})}/>
      </section>)}
      {draft.settlementMode === 'usdc' && <p className="text-xs leading-5 text-gray-500 dark:text-gray-400">{draft.capabilities.includes('arc_agreements') ? 'The Arc address is the fixed project recipient for Agreements. Paying different workers or sellers requires the backend verified-recipient integration; do not substitute a platform wallet for their payout wallets. This is not an escrow deposit address.' : 'Choose accepted stablecoins and add your receiving wallet for each network.'}</p>}
    </div>


    </>}
    {!routingRequired && <p className="mt-5 rounded-xl bg-gray-50 p-4 text-sm leading-6 text-gray-500 dark:bg-white/5">{draft.capabilities.includes('marketplace_payments')?'Marketplace payouts use verified seller destinations.':'No project receiving address is required.'}</p>}
    {draft.checkoutMode === 'human' && draft.capabilities.includes('hosted_checkout') && <XLayerCheckoutSettings defaultRecipient={receivingWallets.xlayer} business={draft.accountType!=='individual'} value={draft.xlayerCheckout} onChange={xlayerCheckout => setDraft({ ...draft, xlayerCheckout,...(!xlayerCheckout&&draft.checkoutDefaultNetwork==='xlayer'?{checkoutDefaultNetwork:undefined}:{}) })} />}

{draft.checkoutMode==='human'&&draft.capabilities.includes('hosted_checkout')&&<section className="mt-6 space-y-2 rounded-2xl border border-gray-200 p-4 dark:border-white/10">
  <label className="flex min-h-11 items-center gap-3 text-sm font-semibold"><input type="checkbox" checked={Boolean(draft.celoCheckout)} disabled={!draft.celoCheckout&&!receivingWallets.celo} onChange={e=>setDraft({...draft,celoCheckout:e.target.checked?{recipient:receivingWallets.celo}:undefined})}/>Accept cNGN on Celo</label>
  {draft.celoCheckout?<p className="break-all text-sm text-gray-500">Pocket receiving wallet<span className="block">{draft.celoCheckout.recipient}</span></p>:!receivingWallets.celo&&<p className="text-sm text-gray-500">Open your Celo wallet in Pocket to get started.</p>}
  {draft.celoCheckout&&<p role="status" className="text-sm text-gray-500">Available to merchants in the Celo checkout pilot.</p>}
</section>}
{draft.checkoutMode==='human'&&draft.capabilities.includes('hosted_checkout')&&<BscCheckoutSettings activated={draft.bscCheckoutActivated} defaultRecipient={receivingWallets.bsc} business={draft.accountType!=='individual'} value={draft.bscCheckout} onChange={bscCheckout=>setDraft({...draft,bscCheckout,...(!bscCheckout&&draft.checkoutDefaultNetwork==='bsc'?{checkoutDefaultNetwork:undefined}:{})})}/>}
{routingRequired && <Field label="Default network" className="mt-4"><PocketSelect showNetworkBalances={false} value={draft.checkoutDefaultNetwork==='bsc'&&draft.bscCheckout?'bsc':draft.checkoutDefaultNetwork === 'xlayer' && draft.xlayerCheckout ? 'xlayer' : draft.defaultNetwork} options={[...draft.networks.filter(network => supportedNetworks.includes(network)).map(network => ({ value: network, label: network === 'arc' ? 'Arc' : network[0].toUpperCase() + network.slice(1) })),...(draft.xlayerCheckout?[{value:'xlayer',label:'X Layer'}]:[]),...(draft.bscCheckout?[{value:'bsc',label:'BNB Chain'}]:[])].sort((a,b)=>CHECKOUT_NETWORK_ORDER.indexOf(a.value as typeof CHECKOUT_NETWORK_ORDER[number])-CHECKOUT_NETWORK_ORDER.indexOf(b.value as typeof CHECKOUT_NETWORK_ORDER[number]))} onChange={value => setDraft({ ...draft, checkoutDefaultNetwork:value==='xlayer'?'xlayer':value==='bsc'?'bsc':undefined,...(!['xlayer','bsc'].includes(value)?{defaultNetwork:value as Network}:{}) })} ariaLabel="Default payment network" /></Field>}

    {localSettlement && <div className="mt-6 grid gap-4 rounded-2xl border border-gray-200 bg-gray-50 p-4 dark:border-white/10 dark:bg-white/[0.03] sm:grid-cols-2">
      <Field label={mobileMoney ? "Mobile money provider" : "Bank"} className="sm:col-span-2"><PocketSelect value={draft.bankCode} options={institutions.map(bank => ({ value: bank.code, label: bank.name }))} onChange={value => { const bank = institutions.find(item => item.code === value); setDraft({ ...draft, bankCode: value, bankName: bank?.name ?? '', bankAccountNumber: '', bankAccountName: '', bankVerifiedAt: undefined }) }} disabled={institutionsLoading} placeholder={institutionsLoading ? 'Loading...' : mobileMoney ? 'Select provider' : 'Select bank'} ariaLabel={mobileMoney ? 'Uganda mobile money provider' : 'Naira settlement bank'} /></Field>
      <Field label={mobileMoney ? "Mobile money number" : "Account number"}><input className={fieldClass()} inputMode="numeric" value={bankAccountNumber} onChange={event => setDraft({ ...draft, bankAccountNumber: mobileMoney ? event.target.value : event.target.value.replace(/\D/g,'').slice(0,10), bankAccountName: '', bankVerifiedAt: undefined })} placeholder={draft.bankAccountLast4 ? `••••••${draft.bankAccountLast4}` : mobileMoney ? '2567XXXXXXXX' : '10-digit account'} /></Field>
      {mobileMoney ? <Field label="Registered account name"><input className={fieldClass()} value={draft.bankAccountName} readOnly={Boolean(draft.bankVerifiedAt && !bankAccountNumber)} onChange={event => setDraft({ ...draft, bankAccountName: event.target.value, bankVerifiedAt: undefined })} placeholder="Name registered with the provider" /></Field> : <BankAccountName projectId={draft.id} bankCode={draft.bankCode} accountNumber={bankAccountNumber} savedName={draft.bankVerifiedAt ? draft.bankAccountName : ''} />}
      <Field label="Bank settlement fallback refund address (Base USDC)" className="sm:col-span-2"><input className={fieldClass()} value={draft.refundAddress} onChange={event => setDraft({ ...draft, refundAddress: event.target.value })} placeholder="0x..." /></Field>
      {draft.bankVerifiedAt && <p className="sm:col-span-2 flex items-center gap-1.5 text-xs font-semibold text-emerald-600 dark:text-emerald-300"><VerificationIcon approved size={17}/> Payout details checked</p>}
    </div>}
    </section></div>}
    {settingsError && <p role="alert" className="mt-4 text-sm text-red-600">{settingsError} {payments&&<button type="button" className="underline" onClick={()=>onNavigate('setup')}>Edit in Settings</button>}</p>}
    {error && <Message tone="error">{error}</Message>}
    {notice && <Message tone="success">{notice}</Message>}
    <button type="button" disabled={busy||(!dirty&&!(!payments&&draft.settlementStatus!=='ready'))} aria-busy={saving} onClick={submitSettings} className="mt-7 flex h-12 w-full sm:w-auto sm:px-8 items-center justify-center gap-2 rounded-full bg-gray-950 text-sm font-semibold text-white transition hover:bg-gray-800 disabled:opacity-50 dark:bg-white dark:text-gray-950">{busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Check className="h-4 w-4" />} {saving?'Saving\u2026':!payments&&draft.settlementStatus!=='ready'?'Continue to payment options':'Save changes'}</button>
  </fieldset>
}

function KeysPanel({ onNavigate, project, keyNames, setKeyNames, newKey, busy, onCreate, onRevoke }: { onNavigate:(tab:PortalSection)=>void; project: Project; keyNames: Record<'test' | 'live', string>; setKeyNames: (value: Record<'test' | 'live', string>) => void; newKey: { value: string; environment: 'test' | 'live' } | null; busy: boolean; onCreate: (environment: 'test' | 'live', purpose?: 'collection' | 'payout') => void; onRevoke: (id: string) => void }) {
  const [purpose,setPurpose]=useState<'general'|'collection'|'payout'>('general')
  const marketplace=project.capabilities.length===1&&project.capabilities[0]==='marketplace_payments'
  function keyEnvironment(key: Project['keys'][number]): 'test' | 'live' {
    return key.environment ?? (key.prefix.startsWith('hpl_test_') ? 'test' : 'live')
  }

  function environmentSection(environment: 'test' | 'live', title: string, scope: string) {
    const keys = project.keys.filter(key => keyEnvironment(key) === environment)
    return <section className="rounded-2xl border border-gray-200 p-4 dark:border-white/10 sm:p-5">
      <h3 className="text-sm font-semibold text-gray-950 dark:text-white">{title}</h3>
      <p className="mt-1 text-xs leading-5 text-gray-500 dark:text-gray-400">{scope}</p>
      {marketplace&&environment==='live'&&<fieldset className="key-access mt-4 min-w-0 text-sm" disabled={busy}>
        <legend className="mb-1">Key access</legend>
        <HistoryFilter title="General integration" options={{collection:'Pocket Business collections',payout:'Pocket Business withdrawals'}}
          value={purpose==='general'?'':purpose} change={id=>setPurpose(id==='collection'||id==='payout'?id:'general')}/>
        {purpose!=='general'&&<p className="mt-2 text-xs text-gray-500 dark:text-gray-400">For Pocket Business server setup only. Keep this key private.</p>}
      </fieldset>}
      {newKey?.environment === environment && <SecretReveal label="Copy this key now" value={newKey.value} />}
      <div className="mt-4 grid gap-3 sm:grid-cols-[1fr_auto]">
        <input className={fieldClass()} value={keyNames[environment]} onChange={event => setKeyNames({ ...keyNames, [environment]: event.target.value })} aria-label={`${title} key name`} placeholder="Key name" />
        <button type="button" disabled={environment === 'test' || !verificationComplete(project) || (!(project.capabilities.length===1&&project.capabilities[0]==='marketplace_payments')&&(!productionVerificationAllows(project)||!needsSettlementRouting(project.capabilities)||project.settlementStatus!=='ready')) || busy || project.operationalStatus === 'suspended' || !keyNames[environment].trim()} onClick={() => onCreate(environment, marketplace&&purpose!=='general'?purpose:undefined)} className="flex h-11 shrink-0 items-center justify-center gap-2 rounded-xl bg-gray-950 px-4 text-xs font-semibold text-white disabled:cursor-not-allowed disabled:opacity-40 dark:bg-white dark:text-gray-950"><Plus className="h-4 w-4" /> Create API key</button>
      </div>
      <div className="mt-4 space-y-2">{keys.length ? keys.map(key => <div key={key.id} className="flex items-center gap-3 rounded-xl bg-gray-50 px-3 py-3 dark:bg-white/[0.04]"><span className="flex h-9 w-9 items-center justify-center rounded-xl bg-white text-gray-600 shadow-sm dark:bg-white/[0.06] dark:text-gray-300"><KeyRound className="h-4 w-4" /></span><div className="min-w-0 flex-1"><p className="truncate text-sm font-semibold text-gray-900 dark:text-white">{key.name}</p><p className="mt-0.5 font-mono text-xs text-gray-400">{key.prefix}••••</p>{key.scopes && <p className="mt-1 text-xs text-gray-500">Scoped backend key · {key.expiresAt && Date.parse(key.expiresAt) <= Date.now() ? 'Expired' : 'Expires ' + new Date(key.expiresAt!).toLocaleDateString()}</p>}</div>{key.revokedAt ? <span className="text-xs font-semibold text-gray-400">Revoked</span> : <button type="button" disabled={busy} onClick={() => onRevoke(key.id)} className="text-xs font-semibold text-red-500">Revoke</button>}</div>) : <EmptyState icon={KeyRound} text={`No ${environment} keys yet.`} />}</div>
    </section>
  }

  return <div><PanelHeader eyebrow="Credentials" title="API keys" copy="Keys authenticate your backend for this project. Keep their values in your server secret manager." />

    {!verificationComplete(project)&&project.operationalStatus!=='suspended'&&<p className="mt-4 text-sm text-gray-600 dark:text-gray-300">
      {project.accountType==='individual'?'Complete Basic verification to create a live key.':project.businessVerification?.status==='submitted'?'Your business verification is under review.':'Verify your business to create a live key.'}{' '}
      <button type="button" disabled={busy} className="font-medium text-blue-600 underline dark:text-blue-300" onClick={()=>onNavigate('verification')}>{project.businessVerification?.status==='submitted'?'View status':'Continue verification'}</button>
    </p>}
    {verificationComplete(project)&&project.operationalStatus!=='suspended'&&!productionVerificationAllows(project)&&!(project.capabilities.length===1&&project.capabilities[0]==='marketplace_payments')&&<p className="mt-4 text-sm">Live access is unavailable for these payment options. <button type="button" disabled={busy} className="underline" onClick={()=>onNavigate('verification')}>Check verification status</button></p>}
    {project.capabilities.length===1&&project.capabilities[0]==='marketplace_payments'?<p className="mt-5 text-xs text-gray-500">Marketplace keys require approved access and current identity verification. Seller destinations are registered separately; no ordinary-checkout receiving account is needed.</p>:project.settlementStatus!=='ready'&&<p className="mt-4 text-sm text-gray-600 dark:text-gray-300">Set up a receiving account in <button type="button" disabled={busy} className="font-medium text-blue-600 underline dark:text-blue-300" onClick={()=>onNavigate('products')}>Payment options</button> before creating a live key.</p>}
    {project.operationalStatus === 'suspended' && <p className="mt-5 rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700 dark:border-red-400/20 dark:bg-red-400/10 dark:text-red-200">This project is suspended. {project.suspensionReason || 'Contact Hash PayLink operations before creating new credentials.'}</p>}
    <div className="mt-6 grid gap-4 lg:grid-cols-2">
      {project.keys.some(key => key.environment === 'test') && environmentSection('test', 'Existing test keys', `These legacy test keys cannot execute payments. Create simulation keys in Sandbox. Project mode: ${project.checkoutMode === 'agentic' ? 'agentic x402' : 'human checkout'}.`)}
      {environmentSection('live', 'Live keys', `Use a secret key to connect your server. Never expose it in your app.`)}
    </div>
  </div>
}

function WebhookPanel({ saving, draft, setDraft, newSecret, busy, onSave, onRotate, savedUrl }: { saving:boolean; draft: Project; setDraft: (project: Project) => void; newSecret: string; busy: boolean; onSave: () => void; onRotate: () => void; savedUrl: string }) {
  const webhookEvents = [
    'checkout.created',
    'payment.processing',
    'payment.confirmed',
    'payment.failed',
    ...(draft.capabilities.includes('arc_agreements') ? [
      'agreement.activated',
      'agreement.step_released',
      'agreement.completed',
      'agreement.cancelled',
      'agreement.refunded',
    ] : []),
  ]
  return <div><PanelHeader eyebrow="Events" title="Webhooks" copy="Receive signed payment updates on your backend. Never fulfill from a browser redirect alone." />
    <Field label="Webhook URL" className="mt-7"><input className={fieldClass()} value={draft.webhookUrl} onChange={event => setDraft({ ...draft, webhookUrl: event.target.value })} placeholder="https://api.yourplatform.com/webhooks/hashpaylink" /></Field>
    <button type="button" disabled={busy||draft.webhookUrl===savedUrl} aria-busy={saving} onClick={onSave} className="mt-4 flex h-11 w-full items-center justify-center gap-2 rounded-xl border border-gray-200 text-xs font-semibold text-gray-700 transition hover:bg-gray-50 disabled:opacity-50 dark:border-white/10 dark:text-gray-200 dark:hover:bg-white/[0.05]">{busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Check className="h-4 w-4" />} {saving?'Saving\u2026':'Save changes'}</button>
    {newSecret && <SecretReveal label="Copy this signing secret now" value={newSecret} />}
    <button type="button" disabled={busy || !savedUrl || draft.webhookUrl !== savedUrl} onClick={onRotate} className="mt-4 flex h-11 w-full items-center justify-center gap-2 rounded-xl bg-gray-950 text-xs font-semibold text-white disabled:opacity-40 dark:bg-white dark:text-gray-950"><RotateCw className="h-4 w-4" /> {draft.webhookConfigured ? 'Rotate signing secret' : 'Create signing secret'}</button>
    <div className="mt-6 grid gap-2 sm:grid-cols-2">{webhookEvents.map(event => <div key={event} className="rounded-xl border border-gray-200 px-3 py-2 font-mono text-xs text-gray-500 dark:border-white/10 dark:text-gray-400">{event}</div>)}</div>
    <div className="mt-7"><p className="text-xs font-semibold text-gray-900 dark:text-white">Recent deliveries</p><div className="mt-3 space-y-2">{draft.webhookDeliveries?.length ? [...draft.webhookDeliveries].reverse().slice(0, 8).map(delivery => <div key={delivery.id} className="flex items-center gap-3 rounded-xl border border-gray-200 px-3 py-2.5 dark:border-white/10"><span className={cn('flex h-7 w-7 items-center justify-center rounded-lg', delivery.status === 'delivered' ? 'bg-emerald-50 text-emerald-600 dark:bg-emerald-400/10 dark:text-emerald-300' : 'bg-red-50 text-red-500 dark:bg-red-400/10 dark:text-red-300')}>{delivery.status === 'delivered' ? <Check className="h-3.5 w-3.5" /> : <Webhook className="h-3.5 w-3.5" />}</span><div className="min-w-0 flex-1"><p className="truncate font-mono text-xs text-gray-700 dark:text-gray-200">{delivery.event}</p><p className="mt-0.5 text-xs text-gray-400">{delivery.responseStatus ? `HTTP ${delivery.responseStatus}` : delivery.status}</p></div></div>) : <EmptyState icon={Webhook} text="No webhook deliveries yet." />}</div></div>
  </div>
}

function QuickstartPanel({ project }: { project: Project }) {
  if(project.checkoutMode==='human' && project.capabilities.includes('hosted_checkout'))return <BuilderQuickstart returnOrigin={project.allowedOrigins[0]||project.website||'https://shop.example'}/>
  const paymentPath = project.checkoutMode
  const hasCheckout = project.capabilities.includes('hosted_checkout')
  const hasAgreements = false // General escrow is under development; no integration snippet is offered.
  const ngnOrderPrice=paymentPath==='human'&&(project.settlementMode==='ngn'||project.profileCountry==='NG'&&project.accountType==='business')
  const modeFields = `    checkoutMode: "${paymentPath}",${paymentPath === 'agentic' ? '\n    agenticType: "agent_treasury",\n    network: process.env.HASH_PAYLINK_NETWORK,' : ['usdc','ngn'].includes(project.settlementMode) ? '\n    paymentSelection: "stablecoins",' : ''}`
  const createCode = `const checkout = await fetch("https://app.hashpaylink.com/api/v2/checkouts", {\n  method: "POST",\n  headers: {\n    "X-API-Key": process.env.HASHPAYLINK_API_KEY,\n    "Idempotency-Key": order.id,\n    "Content-Type": "application/json"\n  },\n  body: JSON.stringify({\n    kind: "service",\n${modeFields}\n    title: "Premium plan",\n    amount: "${ngnOrderPrice?'2000.00':'10'}",${ngnOrderPrice?'\n    currency: "NGN",':''}\n    returnUrl: "${project.allowedOrigins[0] ?? project.website}/complete"\n  })\n}).then(res => res.json());`
  const checkoutCode = paymentPath === 'human'
    ? `${createCode}\n\n// Send a person to Hash PayLink's hosted checkout.\nwindow.location.assign(new URL(checkout.checkoutUrl, "https://app.hashpaylink.com"));`
    : `${createCode}\n\n// Send an agent-wallet user to the hosted Circle wallet checkout.\nconst payerUrl = new URL(checkout.checkoutUrl, "https://app.hashpaylink.com").toString();\n\n// Autonomous agents can use the protocol endpoint directly.\n// The first GET returns HTTP 402 + PAYMENT-REQUIRED.\nconst agentPaymentUrl = new URL(\n  checkout.agentPaymentUrl,\n  "https://app.hashpaylink.com"\n).toString();`
  const agreementPayerEmail = paymentPath === 'human' ? '\n    payerEmail: customer.email,' : ''
  const agreementCode = `const agreement = await fetch("https://app.hashpaylink.com/api/v2/agreements", {\n  method: "POST",\n  headers: {\n    "X-API-Key": process.env.HASHPAYLINK_API_KEY,\n    "Idempotency-Key": order.id,\n    "Content-Type": "application/json"\n  },\n  body: JSON.stringify({\n    template: "fixed_unlock",\n    externalId: order.id,\n    resourceId: "content:premium-report",\n    title: "Premium report access",\n    description: "Unlock one premium research report.",\n    amount: "10",${agreementPayerEmail}\n    recipient: process.env.HASH_PAYLINK_ARC_RECIPIENT,\n    durationSeconds: 86400,\n    cancellationWindowSeconds: 900\n  })\n}).then(res => res.json());\n\n${paymentPath === 'human' ? '// Send agreement.payerReviewPath only to the named customer.' : '// Prepare this agreement through the dedicated agent payer route.'}\n// Mainnet activation is not enabled until deployment review is complete.`
  return <div><PanelHeader eyebrow="Integration" title="Connect your app" copy="Create a checkout on your server, then send your customer to the payment page." />
    {project.settlementMode !== 'usdc' && <p className="mt-4 rounded-xl border border-amber-200 p-4 text-sm leading-6">Local bank/mobile-money settlement is an existing integration reference. New-builder onboarding remains pending the flow audit, AML controls and provider approval. This is stablecoin payment followed by local payout, not payment from a customer's bank account.</p>}
    {hasCheckout && <div className="mt-4 rounded-2xl bg-[#08090c] p-4 text-white"><div className="flex items-center justify-between"><span className="text-xs font-semibold uppercase tracking-wider text-white/40">Checkout · server only</span><CopyButton value={checkoutCode} /></div><pre className="mt-4 overflow-x-auto whitespace-pre text-sm leading-5 text-white/70">{checkoutCode}</pre></div>}
    {hasAgreements && <div className="mt-4 rounded-2xl bg-[#08090c] p-4 text-white"><div className="flex items-center justify-between"><span className="text-xs font-semibold uppercase tracking-wider text-white/40">Arc Agreements · private pilot</span><CopyButton value={agreementCode} /></div><pre className="mt-4 overflow-x-auto whitespace-pre text-sm leading-5 text-white/70">{agreementCode}</pre></div>}
    {hasCheckout && <div className="mt-4 rounded-2xl border border-gray-200 p-4 dark:border-white/10">
      <p className="flex items-center gap-2 text-xs font-semibold text-gray-900 dark:text-white">{paymentPath === 'agentic' ? <Bot className="h-4 w-4 text-blue-600" /> : <UserRound className="h-4 w-4 text-blue-600" />}{paymentPath === 'agentic' ? 'Agentic x402' : 'Human checkout'}</p>
      <p className="mt-2 text-sm leading-5 text-gray-500 dark:text-gray-400">{paymentPath === 'agentic' ? <>Create with <code>checkoutMode: "agentic"</code> and one enabled <code>network</code>. Open <code>checkoutUrl</code> for the authenticated Circle Agent Wallet payer flow, or give <code>agentPaymentUrl</code> to an autonomous x402 client. No human-wallet fallback is issued.</> : <>Create with <code>checkoutMode: "human"</code>, then open <code>checkoutUrl</code>. The payer chooses from this project's enabled human payment routes.</>}</p>
    </div>}
    {hasAgreements && <ArcPilotStatus project={project} />}
    <div className="mt-5 rounded-2xl border border-gray-200 p-4 dark:border-white/10"><h2 className="text-sm font-semibold">Backend configuration</h2><p className="mt-2 text-sm leading-6 text-gray-500">Inject your API key from a secret manager. Never include it in browser or mobile builds.</p><code className="mt-3 block break-all text-xs">HASHPAYLINK_API_KEY=&lt;your live project key&gt;</code><p className="mt-3 text-sm text-gray-500">Configured routes: {project.networks.join(', ') || 'Complete project settings'}.</p></div>
    <Link to="/docs/api" className="mt-5 inline-flex items-center gap-1 text-xs font-semibold text-blue-600 dark:text-blue-300">Open API reference <ChevronRight className="h-3.5 w-3.5" /></Link>
  </div>
}

function ArcPilotStatus({ project }: { project: Project }) {
  const pilot = project.arcAgreementPilot
  const label = pilot?.status === 'approved' ? 'Project approved' : pilot?.status === 'disabled' ? 'Disabled' : 'Draft only'
  return <div className="mt-4 rounded-2xl border border-blue-200 bg-blue-50 p-4 dark:border-blue-400/20 dark:bg-blue-400/10"><div className="flex items-center justify-between gap-3"><p className="text-xs font-semibold text-blue-900 dark:text-blue-100">Arc Agreements · Private pilot</p><span className="rounded-full bg-white/80 px-2.5 py-1 text-xs font-bold uppercase tracking-wide text-blue-700 dark:bg-white/10 dark:text-blue-200">{label}</span></div><p className="mt-2 text-sm leading-5 text-blue-800/80 dark:text-blue-100/70">Agreements use Arc only. Mainnet activation remains unavailable until the deployment and operator are reviewed. Project approval alone does not enable funding.</p>{pilot?.status === 'approved' && <p className="mt-3 text-xs leading-5 text-blue-700/70 dark:text-blue-200/60">Up to <PortalAmount currency="USDC" amount={pilot.maxAgreementUsdc}/> per agreement · <PortalAmount currency="USDC" amount={pilot.dailyVolumeUsdc}/> daily · {pilot.maxActiveAgreements} active · {Math.round(pilot.maxDurationSeconds / 3600)}h maximum</p>}</div>
}

function PortalLoading({ delayed = false }: { delayed?: boolean }) {
  return <main id="developer-content">
    {delayed && <div role="alert" className="mx-5 mt-5 flex flex-wrap items-center gap-3 text-sm text-gray-600 dark:text-gray-300"><span>Taking longer than expected. Check your connection.</span><button type="button" onClick={() => window.location.reload()} className="min-h-11 rounded-full border border-gray-200 px-4 font-medium dark:border-white/10">Try again</button></div>}
    <DeveloperLoadingSkeleton workspace />
  </main>
}
function Field({ label, className, children }: { label: string; className?: string; children: React.ReactNode }) { return <label className={cn('block space-y-1.5', className)}><span className="text-xs font-semibold text-gray-600 dark:text-gray-300">{label}</span>{children}</label> }
function PanelHeader({ eyebrow, title, copy, status }: { eyebrow: string; title: string; copy: string; status?: string }) { return <div className="flex items-start justify-between gap-4"><div><p className="text-xs font-bold uppercase tracking-[0.22em] text-blue-600 dark:text-blue-300">{eyebrow}</p><h1 className="mt-2 text-2xl font-semibold tracking-[-0.035em] text-gray-950 dark:text-white">{title}</h1><p className="mt-2 max-w-xl text-sm leading-6 text-gray-500 dark:text-gray-400">{copy}</p></div>{status && <span className={cn('shrink-0 rounded-full px-2.5 py-1 text-xs font-bold uppercase tracking-wide', status === 'Configured' ? 'bg-emerald-50 text-emerald-700 dark:bg-emerald-400/10 dark:text-emerald-300' : status === 'Suspended' ? 'bg-red-50 text-red-700 dark:bg-red-400/10 dark:text-red-300' : 'bg-amber-50 text-amber-700 dark:bg-amber-400/10 dark:text-amber-300')}>{status}</span>}</div> }
function Message({ tone, children }: { tone: 'error' | 'success'; children: React.ReactNode }) { return <p role={tone === 'error' ? 'alert' : 'status'} className={cn('mt-5 rounded-xl border px-3 py-2 text-xs font-medium', tone === 'error' ? 'border-red-200 bg-red-50 text-red-700 dark:border-red-400/20 dark:bg-red-400/10 dark:text-red-200' : 'border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-400/20 dark:bg-emerald-400/10 dark:text-emerald-200')}>{children}</p> }
function SecretReveal({ label, value }: { label: string; value: string }) {
  if (/^hpl_(xpay|payout)_/.test(value)) return <div className="mt-4 flex items-center justify-between gap-3 rounded-2xl border border-gray-200 p-4 dark:border-white/10">
    <div role="status"><p className="text-sm font-semibold">{value.startsWith('hpl_xpay_')?'Collection':'Withdrawal'} key created</p>
    <p className="mt-1 text-xs text-gray-500 dark:text-gray-400">Copy it before leaving this page.</p></div>
    <CopyButton value={value}/>
  </div>
  return <div className="mt-6 rounded-2xl border border-blue-200 bg-blue-50 p-4 dark:border-blue-400/20 dark:bg-blue-400/10"><div className="flex items-center justify-between gap-3"><div><p className="text-xs font-semibold text-blue-900 dark:text-blue-100">{label}</p><p className="mt-1 text-xs text-blue-700/70 dark:text-blue-200/60">It will not be shown again.</p></div><CopyButton value={value} /></div><code className="mt-3 block break-all rounded-xl bg-white/70 p-3 text-xs text-blue-900 dark:bg-black/20 dark:text-blue-100">{value}</code></div> }
function ProjectIdCard({ value }: { value: string }) { const [copied, setCopied] = useState(false); return <div className="mt-2 rounded-xl border border-gray-200 bg-gray-50 px-3 py-2.5 dark:border-white/10 dark:bg-white/[0.04]"><p className="text-xs font-bold uppercase tracking-[0.16em] text-gray-400">Project ID</p><div className="mt-1 flex items-center gap-2"><code className="min-w-0 flex-1 truncate text-xs font-semibold text-gray-700 dark:text-gray-200" title={value}>{value}</code><button type="button" aria-label="Copy developer project ID" onClick={async () => { await copyToClipboard(value); setCopied(true); setTimeout(() => setCopied(false), 1500) }} className="flex h-7 shrink-0 items-center gap-1 rounded-lg border border-gray-200 bg-white px-2 text-xs font-semibold text-gray-500 transition hover:text-gray-900 dark:border-white/10 dark:bg-white/[0.05] dark:text-gray-300 dark:hover:text-white"><Copy className="h-3 w-3" />{copied ? 'Copied' : 'Copy'}</button></div></div> }
function CopyButton({ value }: { value: string }) { const [copied, setCopied] = useState(false); return <button type="button" onClick={async () => { await copyToClipboard(value); setCopied(true); setTimeout(() => setCopied(false), 1500) }} className="flex h-8 items-center gap-1.5 rounded-lg border border-white/10 bg-white/10 px-2.5 text-xs font-semibold text-current"><Copy className="h-3 w-3" />{copied ? 'Copied' : 'Copy'}</button> }
function EmptyState({ icon: Icon, text }: { icon: typeof Webhook; text: string }) { return <div className="flex min-h-32 flex-col items-center justify-center rounded-2xl border border-dashed border-gray-200 text-gray-400 dark:border-white/10"><Icon className="h-5 w-5" /><p className="mt-2 text-xs">{text}</p></div> }
