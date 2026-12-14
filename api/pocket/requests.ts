import {isAddress} from 'viem'
import {PublicKey} from '@solana/web3.js'
import {findBscWalletOwner,readBscWallet} from './bsc-wallet.js'
import {findPaymentOwnerByAddress} from '../privy-circle-link.js'
import {REQUEST_ASSETS,requestNetworks,requestAsset,type RequestNetwork,type RequestAsset} from '../../src/pocket/lib/pocketRequestAssets.js'
import {verifyRequestTransfer} from './request-transfer-proof.js'
import {readStockNotices} from './xstocks-notifications-store.js'
import {randomBytes} from 'node:crypto'
import { isPocketId, normalizePocketId } from '../../src/pocket/lib/pocketId.js'
import {pocketRequestPaymentPath} from '../../src/pocket/lib/pocketRequestPaymentPath.js'
import type { Request, Response } from 'express'
import { Connection } from '@solana/web3.js'
import { localCurrencyProfileRepository, verifiedPrivyUser, type ProfileRepository } from '../local-currency-profile.js'
import { circleLinkKey, readCircleLink, type CircleLinkRecord } from '../privy-circle-link.js'
import { findEvmUsdcTransfer, normalizeEvmUsdcChain, verifyEvmUsdcTransfer } from '../usdc-transfer-verify.js'
import { findSolanaUsdcTransfer, solanaUsdcTransferParties } from './wallet-chain-activity.js'
import { pocketRequestRepository, type PocketRequestRepository } from './request-store.js'
import { isCircleBridgeComplete, readCircleBridgeStatus } from './circle-bridge-status.js'
import { sendPocketPush } from './push-devices.js'

type Dependencies = { findPaymentOwner?:typeof findPaymentOwnerByAddress; findBscOwner?:typeof findBscWalletOwner; readBsc?:typeof readBscWallet; eurcEnabled?:()=>boolean; nativeEnabled?:()=>boolean; solEnabled?:()=>boolean; readEmbeddedWallet?: (owner:string)=>Promise<string|undefined>; verifyAsset?:typeof verifyRequestTransfer; verifyUser(req: Request): ReturnType<typeof verifiedPrivyUser>; profiles: ProfileRepository; repository: PocketRequestRepository; readWallet?: (key: string) => Promise<CircleLinkRecord | null>; verifyEvm?: typeof verifyEvmUsdcTransfer; findEvm?: typeof findEvmUsdcTransfer; findSolana?: typeof findSolanaUsdcTransfer; solanaConnection?: () => Connection; readBridgeStatus?: typeof readCircleBridgeStatus }
const fail = (res: Response, status: number, message: string) => res.status(status).json({ ok: false, error: { message } })
const maskedEmail = (email: string) => {
  const [local, domain] = email.toLowerCase().split('@')
  if (!local || !domain) return 'Pocket user'
  return `${local.slice(0, 2)}...${local.slice(-2)}@${domain}`
}
const profileName = (profile: Awaited<ReturnType<ProfileRepository['getByPocketId']>>) => profile?.nameStatus === 'kyc_verified' && profile.resolvedName ? profile.resolvedName : maskedEmail(profile?.email || '')
const publicRequest = (item: Awaited<ReturnType<PocketRequestRepository['listFor']>>[number], userId: string) => ({ id: item.id, eventId: item.eventId, direction: item.recipientId === userId ? 'incoming' : 'outgoing', senderPocketId: item.senderPocketId, senderName: item.senderName, recipientPocketId: item.recipientPocketId, recipientName: item.recipientName || (item.linkCode?'Anyone with the link':`Pocket ${item.recipientPocketId}`), ...(item.linkCode&&item.senderId===userId?{linkUrl:'https://pocket.hashpaylink.com/request/'+item.linkCode}:{}), asset:item.asset||'USDC', submittedHash:item.submittedHash, title: item.title, amount: item.amount, flexibleAmount: item.flexibleAmount, network: item.network, paymentPath: pocketRequestPaymentPath(item.id), recipientAddress: item.senderAddress || '', status: item.status, transactionHash: item.transactionHash || '', createdAt: item.createdAt, updatedAt: item.updatedAt })

export function createPocketRequestsHandler(deps: Dependencies) {
  const enabledAsset=(asset:string)=>asset==='EURC'?(deps.eurcEnabled?.()??process.env.POCKET_EURC_REQUESTS_ENABLED==='true'):asset==='SOL'?(deps.solEnabled?.()??process.env.POCKET_NATIVE_SOL_SEND_ENABLED==='true'):['ETH','POL','EURC'].includes(asset)?(deps.nativeEnabled?.()??process.env.POCKET_NATIVE_SEND_ENABLED==='true'):true
  const readAddress=async(owner:string,network:string)=>network==='xlayer'?await (deps.readEmbeddedWallet|| (async id=>(await readStockNotices()).wallets[id]?.address))(owner):(await deps.readWallet?.(circleLinkKey(owner,network as any)))?.circleWalletAddress

  const notifyPaid = (request: Awaited<ReturnType<PocketRequestRepository['getFor']>>) => {
    void Promise.allSettled([
      sendPocketPush(request.senderId, 'request-paid-received:' + request.id, {
        title: 'Request paid',
        body: `${request.amount} ${request.asset||'USDC'} received for ${request.title}.`,
        path: '/activity?receipt='+encodeURIComponent(request.eventId),
        tag: 'pocket-request:' + request.id,
      }),
      sendPocketPush(request.recipientId, 'request-paid-sent:' + request.id, {
        title: 'Request paid',
        body: `Your ${request.amount} ${request.asset||'USDC'} payment for ${request.title} was successful.`,
        path: '/activity?receipt='+encodeURIComponent(request.eventId),
        tag: 'pocket-request:' + request.id,
      }),
    ])
  }

  const reconcileAccepted = async (viewerId: string, id: string) => {
    const request = await deps.repository.getFor(viewerId, id)
    if (request.status !== 'accepted'||(request.asset||'USDC')!=='USDC'||request.network==='xlayer') return request
    if (!deps.readWallet || !request.senderAddress) return request
    const network = request.network === 'multi' ? 'base' : request.network
    const payerWallet = await deps.readWallet(circleLinkKey(request.recipientId, network))
    if (!payerWallet?.circleWalletAddress) return request
    const notBefore = request.updatedAt
    const match = network === 'solana'
      ? await (deps.findSolana ?? findSolanaUsdcTransfer)({
          payer: payerWallet.circleWalletAddress,
          recipient: request.senderAddress,
          amount: request.amount,
          notBefore,
        })
      : await (deps.findEvm ?? findEvmUsdcTransfer)({
          chain: normalizeEvmUsdcChain(network)!,
          payer: payerWallet.circleWalletAddress,
          recipient: request.senderAddress,
          minAmount: request.amount,
          exactAmount: true,
          notBefore: new Date(notBefore).toISOString(),
          notAfter: new Date(Date.now() + 120_000).toISOString(),
        })
    if (!match?.txHash) return request
    const paid = await deps.repository.markPaid(request.recipientId, request.id, match.txHash)
    notifyPaid(paid)
    return paid
  }

  return async function handler(req: Request, res: Response) {
    if (req.method !== 'GET' && req.method !== 'POST') return fail(res, 405, 'Method not allowed.')
    try {
      res.setHeader('Cache-Control','no-store')
      if(req.method==='GET'&&req.query?.capabilities==='1')return res.json({ok:true,assets:REQUEST_ASSETS.filter(enabledAsset).map(asset=>({asset,networks:requestNetworks(asset)}))})
      if(req.method==='GET'&&req.query?.link){
        const item=await deps.repository.getLink(String(req.query.link))
        return res.json({ok:true,preview:{senderName:item.senderName.includes('@')?'Pocket '+item.senderPocketId:item.senderName,senderPocketId:item.senderPocketId,title:item.title,amount:item.amount,asset:item.asset||'USDC',network:item.network,status:item.status}})
      }
      const multiAssetClient=req.headers['x-pocket-request-assets']==='1'
      const needsMulti=(r:{asset?:string;network:string})=>(r.asset||'USDC')!=='USDC'||r.network==='xlayer'
      const identity = await deps.verifyUser(req)
      if(req.method==='POST' && (req.body?.action==='resolve-address' || (req.body?.action==='resolve-recipient' && req.body?.digitalAssets===true))){
        const network=req.body.network
        if(!['base','arc','solana','bsc','xlayer'].includes(network))return fail(res,400,'Choose a supported network.')
        const valid=(address:unknown):address is string=>{
          if(typeof address!=='string'||address.length>44)return false
          if(network!=='solana')return isAddress(address)
          try{return new PublicKey(address).toBase58()===address}catch{return false}
        }
        const reverse=req.body.action==='resolve-address'
        const query=reverse?req.body.address:normalizePocketId(req.body.pocketId)
        if(reverse?!valid(query):!isPocketId(query))return fail(res,400,'Check the recipient details.')
        const missing=()=>reverse?res.json({ok:true,recipient:null}):fail(res,404,'Pocket ID not found.')
        try{
          const owner=reverse ? (network==='bsc'||network==='xlayer'
            ? await (deps.findBscOwner??findBscWalletOwner)(query)
            : await (deps.findPaymentOwner??findPaymentOwnerByAddress)(network,query)) : null
          if(reverse && (!owner || owner===identity.userId))return missing()
          const profile=reverse?await deps.profiles.get(owner!):await deps.profiles.getByPocketId(query)
          if(!profile || !isPocketId(profile.pocketId) || (reverse && profile.privyUserId!==owner))return missing()
          const user=profile.privyUserId
          if(user===identity.userId)return fail(res,400,'Choose another Pocket user.')
          let address:string|undefined
          if(network==='bsc')address=(await (deps.readBsc??readBscWallet)(user))?.address
          else if(network==='xlayer')address=await readAddress(user,network)
          else {
            const linked=await deps.readWallet?.(circleLinkKey(user,network))
            if(linked && linked.privyUserId===user && linked.chain===network && (linked.purpose??'payment')==='payment')address=linked.circleWalletAddress
          }
          if(!valid(address))return reverse?missing():fail(res,409,'This user has no wallet on this network.')
          if(reverse && (network==='solana'?address!==query:address.toLowerCase()!==query.toLowerCase()))return missing()
          const [local,domain]=(profile.email||'').toLowerCase().split('@')
          const name=local&&domain?(local.length<=4?local[0]+'...@'+domain:maskedEmail(profile.email!)):'Pocket user'
          return res.json({ok:true,recipient:{pocketId:profile.pocketId,name,network,address}})
        }catch{return fail(res,503,'Could not check this recipient. Try again.')}
      }
      const sender = await deps.profiles.ensure(identity)
      if (req.method === 'POST' && req.body?.action === 'resolve-request-user') {
        const pocketId = normalizePocketId(req.body?.pocketId)
        if (!isPocketId(pocketId)) return fail(res, 400, 'Enter a valid Pocket ID.')
        if (pocketId === sender.profile.pocketId) return fail(res, 400, 'You cannot request money from yourself.')
        const recipient = await deps.profiles.getByPocketId(pocketId)
        if (!recipient) return fail(res, 404, 'Pocket user was not found.')
        if (recipient.privyUserId === identity.userId) return fail(res, 400, 'Choose another Pocket user.')
        return res.json({ ok: true, user: { pocketId: recipient.pocketId, displayName: profileName(recipient), verified: recipient.nameStatus === 'kyc_verified' } })
      }
      if (req.method === 'POST' && req.body?.action === 'resolve-recipient') {
        const pocketId = normalizePocketId(req.body?.pocketId)
        const network = ['base', 'arbitrum', 'arc', 'solana', 'ethereum', 'polygon'].includes(req.body?.network) ? req.body.network as 'base' | 'arbitrum' | 'arc' | 'solana' | 'ethereum' | 'polygon' : null
        if (!isPocketId(pocketId) || !network) return fail(res, 400, 'Enter a valid Pocket ID and network.')
        if (pocketId === sender.profile.pocketId) return fail(res, 400, 'You cannot send to your own Pocket ID.')
        const recipient = await deps.profiles.getByPocketId(pocketId)
        if (!recipient) return fail(res, 404, 'Pocket user was not found.')
        if (recipient.privyUserId === identity.userId) return fail(res, 400, 'Choose another Pocket user.')
        if (!deps.readWallet) return fail(res, 503, 'Pocket recipient lookup is unavailable.')
        const wallet = await deps.readWallet(circleLinkKey(recipient.privyUserId, network))
        if (!wallet?.circleWalletAddress) return fail(res, 409, `This Pocket user has not opened a ${network === 'ethereum' ? 'Ethereum' : network === 'polygon' ? 'Polygon' : network === 'solana' ? 'Solana' : network === 'arbitrum' ? 'Arbitrum' : network === 'arc' ? 'Arc' : 'Base'} wallet yet.`)
        return res.json({ ok: true, recipient: { pocketId: recipient.pocketId, name: profileName(recipient), network, address: wallet.circleWalletAddress } })
      }
      if(req.method==='POST'&&req.body?.action==='claim-link'){
        const preview=await deps.repository.getLink(String(req.body.code||''))
        if(needsMulti(preview)&&!multiAssetClient)return fail(res,409,'Update Pocket to pay this asset request.')
        const item=await deps.repository.claimLink(identity.userId,String(req.body.code||''),sender.profile.pocketId,profileName(sender.profile))
        return res.json({ok:true,request:publicRequest(item,identity.userId)})
      }
      if (req.method === 'POST' && ['create','create-link'].includes(req.body?.action)) {
        const viaLink=req.body.action==='create-link'
        const recipient = viaLink?{privyUserId:'',pocketId:''}:await deps.profiles.getByPocketId(String(req.body?.recipientPocketId ?? ''))
        if (!recipient) return fail(res, 404, 'Pocket user was not found.')
        if (recipient.privyUserId === identity.userId) return fail(res, 400, 'Choose another Pocket user.')
        const network = String(req.body?.network||'base') as RequestNetwork
        const asset = String(req.body?.asset||'USDC') as RequestAsset
        if(needsMulti({asset,network})&&!multiAssetClient)return fail(res,409,'Update Pocket to request this asset.')
        if(!enabledAsset(asset))return fail(res,409,'Requests for this asset are not available yet.')
        if(!requestAsset(network,asset))return fail(res,400,'Choose a supported asset and network.')
        const address=await readAddress(identity.userId,network)
        if(!address)return fail(res,409,'Open your '+network+' Pocket wallet before requesting payment.')
        const saved = await deps.repository.create({ eventId: req.body?.eventId, senderId: identity.userId, senderPocketId: sender.profile.pocketId, senderName: profileName(sender.profile), senderAddress: address, asset, recipientId: recipient.privyUserId, recipientPocketId: recipient.pocketId, recipientName: viaLink?'Anyone with the link':profileName(recipient as any), ...(viaLink?{linkCode:randomBytes(24).toString('base64url')}:{}), title: String(req.body?.title ?? '').trim().slice(0, 100) || 'Payment request', amount: String(req.body?.amount ?? '').trim(), flexibleAmount: false, network })
        if (!saved.replayed && !viaLink) void sendPocketPush(recipient.privyUserId, 'request-created:' + saved.request.id, {
          title: 'New payment request',
          body: 'Open Pocket to review it.',
          path: '/notifications',
          tag: 'pocket-request:' + saved.request.id,
        }).catch(() => undefined)
        return res.status(saved.replayed ? 200 : 201).json({ ok: true, request: publicRequest(saved.request, identity.userId) })
      }
      if (req.method === 'POST' && req.body?.action === 'prepare-payment') {
        const request = await deps.repository.getFor(identity.userId, String(req.body.id || ''))
        if(needsMulti(request)&&!multiAssetClient)return fail(res,409,'Update Pocket to pay this asset request.')
        if (request.recipientId !== identity.userId || request.status !== 'accepted') return fail(res, 409, 'This request is not awaiting your payment.')
        if (request.senderAddress) return res.json({ok:true,request:publicRequest(request,identity.userId)})
        if (!deps.readWallet || request.network === 'multi') return fail(res,409,'This older request needs a new request from the sender.')
        const address = await readAddress(request.senderId,request.network)
        if (!address) return fail(res,409,'The sender needs to open their Pocket wallet on this network before you can pay.')
        const prepared = await deps.repository.preparePayment(identity.userId,request.id,address)
        return res.json({ok:true,request:publicRequest(prepared,identity.userId)})
      }
      if (req.method === 'POST' && req.body?.action === 'cancel') {
        const request = await deps.repository.cancel(identity.userId, req.body?.id)
        return res.json({ ok: true, request: publicRequest(request, identity.userId) })
      }
      if (req.method === 'POST' && req.body?.action === 'mark-read') {
        await deps.repository.markRead(identity.userId)
        return res.json({ ok: true })
      }
      if (req.method === 'POST' && (req.body?.action === 'accept' || req.body?.action === 'decline')) {
        const decided = await deps.repository.decide(identity.userId, req.body?.id, req.body.action)
        void sendPocketPush(decided.senderId, 'request-' + decided.status + ':' + decided.id, {
          title: decided.status === 'accepted' ? 'Request accepted' : 'Request declined',
          body: decided.status === 'accepted' ? 'Your request is ready for payment.' : 'Your request was declined.',
          path: '/activity/collections?kind=requests',
          tag: 'pocket-request:' + decided.id,
        }).catch(() => undefined)
        return res.json({ ok: true, request: publicRequest(decided, identity.userId) })
      }
      if (req.method === 'POST' && req.body?.action === 'route-status') {
        const route = await deps.repository.readRoute(identity.userId, String(req.body?.id ?? ''))
        return res.json({ ok: true, route })
      }
      if (req.method === 'POST' && req.body?.action === 'route-start') {
        const result = await deps.repository.startRoute(identity.userId, String(req.body?.id ?? ''), {
          source: String(req.body?.source ?? ''),
          destination: String(req.body?.destination ?? ''),
          amount: String(req.body?.amount ?? ''),
        })
        return res.json({ ok: true, route: { ...result.route, claimed: result.claimed } })
      }
      if (req.method === 'POST' && req.body?.action === 'route-update') {
        const phase = String(req.body?.phase ?? '')
        const txHash = String(req.body?.transactionHash ?? '')
        if (phase === 'completed') {
          const current = await deps.repository.readRoute(identity.userId, String(req.body?.id ?? ''))
          if (!current || !txHash || current.txHash !== txHash) return fail(res, 409, 'Pocket payment route is not ready to complete.')
          const provider = await (deps.readBridgeStatus ?? readCircleBridgeStatus)(current.source, txHash,undefined,{ownerId:identity.userId,destination:current.destination,amount:current.amount})
          if (!isCircleBridgeComplete(provider.status)) return fail(res, 409, 'USDC is still moving. Pocket will continue after confirmed arrival.')
        }
        const route = await deps.repository.updateRoute(identity.userId, String(req.body?.id ?? ''), {
          phase,
          txHash,
        })
        return res.json({ ok: true, route })
      }
      if (req.method === 'POST' && req.body?.action === 'reconcile') {
        const request = await reconcileAccepted(identity.userId, String(req.body?.id ?? ''))
        return res.json({ ok: true, request: publicRequest(request, identity.userId) })
      }
      if (req.method === 'POST' && req.body?.action === 'complete') {
        const request = await deps.repository.getFor(identity.userId, String(req.body?.id ?? ''))
        if (request.recipientId !== identity.userId) return fail(res, 403, 'Only the requested Pocket user can pay this request.')
        if (request.status === 'paid') return res.json({ ok: true, request: publicRequest(request, identity.userId) })
        if (request.status !== 'accepted') return fail(res, 409, 'Accept this request before paying.')
        const txHash = String(req.body?.transactionHash ?? '').trim()
        if (!deps.readWallet) return fail(res, 503, 'Pocket wallet lookup is unavailable.')
        const payer=await readAddress(identity.userId,request.network==='multi'?'base':request.network)
        if(!payer||!request.senderAddress)return fail(res,409,'Pocket wallet details are incomplete for this request.')
        if((request.asset||'USDC')!=='USDC'||request.network==='xlayer'){
          await deps.repository.recordSubmitted(identity.userId,request.id,txHash)
          await (deps.verifyAsset||verifyRequestTransfer)({network:request.network,asset:request.asset,amount:request.amount,payer,recipient:request.senderAddress,txHash,notBefore:request.acceptedAt||request.createdAt})
        }else{
        const payerWallet = {circleWalletAddress:payer}
        if (!payerWallet?.circleWalletAddress || !request.senderAddress) return fail(res, 409, 'Pocket wallet details are incomplete for this request.')
        if (request.network === 'solana') {
          if (!/^[1-9A-HJ-NP-Za-km-z]{64,120}$/.test(txHash)) return fail(res, 400, 'A valid Solana transaction is required.')
          const transaction = await (deps.solanaConnection?.() ?? new Connection(String(process.env.SOLANA_RPC_URL || 'https://api.mainnet-beta.solana.com'), 'confirmed')).getParsedTransaction(txHash, { maxSupportedTransactionVersion: 0, commitment: 'confirmed' })
          if (!transaction || transaction.meta?.err) return fail(res, 409, 'Payment is still confirming. Try again shortly.')
          const transfer = solanaUsdcTransferParties(request.senderAddress, transaction.meta?.preTokenBalances, transaction.meta?.postTokenBalances)
          if (transfer.ownerDelta + 0.000001 < Number(request.amount) || transfer.counterparty !== payerWallet.circleWalletAddress) return fail(res, 409, 'The confirmed USDC transfer does not match this request.')
        } else {
          const chain = normalizeEvmUsdcChain(request.network)
          if (!chain || !deps.verifyEvm) return fail(res, 503, 'Pocket payment verification is unavailable.')
          if (!/^0x[a-fA-F0-9]{64}$/.test(txHash)) return fail(res, 400, 'A valid transaction is required.')
          try {
            await deps.verifyEvm({ chain, txHash, payer: payerWallet.circleWalletAddress, recipient: request.senderAddress, minAmount: request.amount, notBefore: new Date(request.createdAt).toISOString() })
          } catch (reason) {
            const message = reason instanceof Error ? reason.message : ''
            if (/receipt was not found yet|confirmation block was not available/i.test(message)) return fail(res, 409, 'Payment is still confirming. Pocket will keep checking.')
            if (/RPC|PRIVATE_RPC_URL|temporarily unavailable/i.test(message)) return fail(res, 503, 'Payment confirmation is temporarily unavailable. Pocket will keep your transfer pending.')
            return fail(res, 409, 'The confirmed USDC transfer does not match this request.')
          }
        }
        }
        const paid = await deps.repository.markPaid(identity.userId, request.id, txHash)
        notifyPaid(paid)

        return res.json({ ok: true, request: publicRequest(paid, identity.userId) })
      }
      if (req.method === 'POST') return fail(res, 400, 'Choose a valid request action.')
      const requests = await deps.repository.listFor(identity.userId)
      const notifications = requests.filter(r=>multiAssetClient||!needsMulti(r)).map(item => publicRequest(item, identity.userId))
      const lastRead = await deps.repository.lastRead(identity.userId)
      return res.json({ ok: true, unreadCount: notifications.filter(item => item.direction === 'incoming' && ['pending', 'accepted'].includes(item.status) && item.updatedAt > lastRead).length, requests: notifications })
    } catch (reason) {
      const error = reason as Error & { status?: number }
      return fail(res, error.status && error.status < 500 ? error.status : 503, error.message || 'Pocket requests are temporarily unavailable.')
    }
  }
}
export default createPocketRequestsHandler({ verifyUser: verifiedPrivyUser, profiles: localCurrencyProfileRepository, repository: pocketRequestRepository, readWallet: readCircleLink, verifyEvm: verifyEvmUsdcTransfer, findEvm: findEvmUsdcTransfer, findSolana: findSolanaUsdcTransfer })
