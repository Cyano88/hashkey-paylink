import {createHmac, timingSafeEqual} from 'node:crypto'
import {type SmileConfig} from './smile-provider.js'
export const v3Failure = (message:string,status=503,code?:string,retryable=status>=500||status===429) => Object.assign(new Error(message),{status,code,retryable})
const host=(c:SmileConfig)=>c.environment==='production'?'https://api.smileidentity.com':'https://testapi.smileidentity.com'
async function json(response:Response){
 const data=await response.json().catch(()=>null)
 if(!response.ok){
  if(response.status===402)throw v3Failure('Identity verification is unavailable. Please contact Pocket support.',503,'KYC_FUNDING_REQUIRED',false)
  if(response.status===403)throw v3Failure('This verification is not available yet. Please contact Pocket support.',503,'KYC_NOT_PERMITTED',false)
  if(response.status===401)throw v3Failure('Identity verification is unavailable. Please contact Pocket support.',503,'KYC_PROVIDER_AUTH',false)
  throw v3Failure('Identity verification could not connect. Please try again.',503,'KYC_PROVIDER_UNAVAILABLE',response.status>=500||response.status===429)
 }
 if(!data||typeof data!=='object')throw v3Failure('Invalid verification response.')
 return data
}
export async function smileV3Token(config:SmileConfig, binding?:{product:string;reference:string;callbackUrl:string;country:string;idType?:string;nin?:string;enrolledUser?:string}){
 const form=new FormData()
 if(binding?.nin!==undefined&&(binding.country!=='NG'||binding.idType!=='NIN_V2'||binding.product!=='biometric_kyc'||!/^\d{11}$/.test(binding.nin)))throw v3Failure('Invalid NIN binding.',400)
 if(binding?.enrolledUser!==undefined){
  if(!binding.nin||!binding.enrolledUser||process.env.POCKET_NAIRA_ENROLLED_SELFIE!=='true')throw v3Failure('Verification unavailable.')
  form.set('user_id',binding.enrolledUser)
  form.set('use_enrolled_image','true')
 }
 if(binding){
  form.set('product',binding.product)
  form.set('partner_params',JSON.stringify({internal_reference:binding.reference}))
  // The server-only enrolled flow sends identity fields once, on the job.
  // Hosted onboarding still binds them at token creation.
  const payload=binding.enrolledUser ? {callback_url:binding.callbackUrl} : {
   country:binding.country,...binding.idType?{id_type:binding.idType}:{},
   ...(binding.nin?{id_number:binding.nin}:{}),callback_url:binding.callbackUrl
  }
  form.set('payload',JSON.stringify(payload))
 }
 const response=await fetch(host(config)+'/v3/token',{method:'POST',redirect:'error',headers:{'SmileID-API-Key':config.apiKey,'SmileID-Partner-ID':config.partnerId,Accept:'application/json'},body:form,signal:AbortSignal.timeout(15000)})
 const data=await json(response);if(typeof data.token!=='string'||!data.token)throw v3Failure('Invalid verification session.');return data.token as string
}
export async function smileV3Status(config:SmileConfig,jobId:string){
 if(!/^job_[0-9a-hjkmnp-tv-z]{26}$/.test(jobId))throw v3Failure('Invalid provider reference.',400)
 const token=await smileV3Token(config)
 const response=await fetch(host(config)+'/v3/status/'+encodeURIComponent(jobId),{headers:{'SmileID-Token':token,'SmileID-Partner-ID':config.partnerId,Accept:'application/json'},signal:AbortSignal.timeout(15000)})
 if(response.status===404)return{status:'not_found',job_id:jobId}
 return json(response)
}
export function validV3Signature(config:SmileConfig,headers:Record<string,unknown>){
 const timestamp=headers['response-timestamp'],signature=headers['response-signature']
 if(typeof timestamp!=='string'||typeof signature!=='string'||!Number.isFinite(Date.parse(timestamp))||Math.abs(Date.now()-Date.parse(timestamp))>86400000)return false
 const expected=createHmac('sha256',config.apiKey).update(timestamp).update(config.partnerId).update('sid_request').digest()
 const actual=Buffer.from(signature,'base64');return actual.length===expected.length&&timingSafeEqual(actual,expected)
}

// The replay destination is constructed only from backend configuration and the
// stored session proof. Browser input must never choose a callback destination.
export async function smileV3Replay(config:SmileConfig,jobId:string,binding:{reference:string;proof:string}){
 if(!/^job_[0-9a-hjkmnp-tv-z]{26}$/.test(jobId))throw v3Failure('Invalid provider reference.',400)
 const token=await smileV3Token(config)
 if(!/^pkyc_[a-f0-9]{32}$/.test(binding.reference)||!/^[a-f0-9]{64}$/.test(binding.proof))throw v3Failure('Invalid callback binding.',400)
 const callback=new URL(config.callbackUrl);callback.searchParams.set('reference',binding.reference);callback.searchParams.set('proof',binding.proof)
 const body=new FormData();body.set('callback_url',callback.toString())
 const response=await fetch(host(config)+'/v3/replay/'+encodeURIComponent(jobId),{method:'POST',body,headers:{'SmileID-Token':token,'SmileID-Partner-ID':config.partnerId,Accept:'application/json'},signal:AbortSignal.timeout(15000)})
 return json(response)
}
export async function assertSmileV3Policy(config:SmileConfig,policy:{country?:string;product:string;idSelection:Record<string,string[]>}):Promise<string[]>{
 const country=policy.country || 'NG'
 if(!['NG','UG'].includes(country))throw v3Failure('Unsupported verification country.',400)
 const requested=policy.idSelection[country] || []
 const token=await smileV3Token(config)
 const [response,documents,legacyDocuments]=await Promise.all([
  fetch(host(config)+'/v3/services/config',{headers:{'SmileID-Token':token,'SmileID-Partner-ID':config.partnerId,'SmileID-Source-SDK':'hosted_web','SmileID-Source-SDK-Version':'12.6.1',Accept:'application/json'},signal:AbortSignal.timeout(15000)}).then(json),
  policy.product==='doc_verification'?fetch(host(config)+'/v3/services/supported_documents?country_code='+country,{headers:{Accept:'application/json'},signal:AbortSignal.timeout(15000)}).then(json):Promise.resolve(null),
  policy.product==='doc_verification'?fetch(host(config)+'/v1/services?locale=en-GB',{headers:{Accept:'application/json'},signal:AbortSignal.timeout(15000)}).then(json).catch(()=>null):Promise.resolve(null),
 ])
 const allowed=response.idSelection?.[policy.product]?.[country]
 const documentTypes=documents?.valid_documents?.find((item:{country?:{code?:string}})=>item.country?.code===country)?.id_types?.map((item:{code?:string})=>item.code)
 // V12 explicitly supports legacy document codes through this same catalogue.
 // Preserve the provider code; never alias NIN_V2 (number lookup) to a document.
 const legacyTypes=legacyDocuments?.hosted_web?.doc_verification?.[country]?.id_types
 const selected=requested.filter(id=>Array.isArray(allowed)&&allowed.includes(id)&&(!documents||Array.isArray(documentTypes)&&documentTypes.includes(id)||typeof legacyTypes?.[id]?.label==='string'&&legacyTypes[id].label.trim().length>0))
 if(!selected.length||policy.product!=='doc_verification'&&selected.length!==requested.length)throw v3Failure(country==='UG'?'Uganda identity verification is not available yet. Please try again once it is enabled.':'This verification is not available yet. Please contact Pocket support.',503,'KYC_METHOD_UNAVAILABLE',false)
 return selected
}
export function smileIdentityMatchKey(config:SmileConfig){
 const key=process.env.POCKET_KYC_IDENTITY_MATCH_KEY?.trim()
 if(key)return key
 if(config.environment==='sandbox')return config.apiKey
 throw v3Failure('Identity verification is not available yet. Please contact Pocket support.',503,'KYC_MATCH_KEY_REQUIRED',false)
}

// Server-only job. No token, raw number or provider error is returned to the app.
export async function submitEnrolledNin(config:SmileConfig,input:{
 reference:string;callbackUrl:string;user:string;nin:string;first:string;last:string;email:string;at:number
}){
 const binding={country:'NG',idType:'NIN_V2',product:'biometric_kyc',
  reference:input.reference,callbackUrl:input.callbackUrl,enrolledUser:input.user,nin:input.nin}
 const token=await smileV3Token(config,binding)
 const form=new FormData()
 form.set('country',binding.country)
 form.set('id_type',binding.idType)
 form.set('id_number',binding.nin)
 form.set('consent',JSON.stringify({granted:true,granted_at:new Date(input.at).toISOString(),
  notice_language:'EN',notice_privacy_policy_url:'https://app.hashpaylink.com/docs/privacy'}))
 form.set('user_details',JSON.stringify({given_names:input.first,last_name:input.last,email:input.email}))
 const response=await fetch(host(config)+'/v3/biometric_kyc',{method:'POST',redirect:'error',body:form,
  headers:{'SmileID-Token':token,'SmileID-Partner-ID':config.partnerId,Accept:'application/json'},signal:AbortSignal.timeout(15000)})
 const result=await json(response)
 if(response.status!==202||result.status!=='accepted'||result.user_id!==input.user||!/^job_[0-9a-hjkmnp-tv-z]{26}$/.test(result.job_id))throw v3Failure('Deposit verification unavailable.')
 return result.job_id as string
}
