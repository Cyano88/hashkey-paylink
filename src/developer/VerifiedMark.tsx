import {Badge} from 'lucide-react'

type Verification = {
  accountType?: string
  personalKycVerified?: boolean
  businessVerification?: {status:string}
  removal?: unknown
}

export function verifiedLabel(app: Verification) {
  if (app.removal) return undefined
  if (app.accountType === 'individual') return app.personalKycVerified === true ? 'Identity verified' : undefined
  return app.businessVerification?.status === 'approved' ? 'Business verified' : undefined
}

export function VerificationIcon({size=18,approved=false}:{size?:number;approved?:boolean}) {
  return <span aria-hidden="true" className="relative inline-flex shrink-0" style={{width:size,height:size,color:approved?'#059669':undefined}}>
    <Badge size={size} strokeWidth={approved?1.6:1.8} fill={approved?'currentColor':'none'}/>
    <svg className="absolute inset-0" width={size} height={size} viewBox="0 0 24 24" fill="none">
      <path d="m7.8 12 2.8 2.8 5.6-5.6" stroke={approved?'white':'currentColor'} strokeWidth={approved?2.5:2} strokeLinecap="round" strokeLinejoin="round"/>
    </svg>
  </span>
}

export default function VerifiedMark({label,size=18}:{label?:string;size?:number}) {
  return label?<span role="img" aria-label={label} title={label} className="inline-flex shrink-0"><VerificationIcon size={size} approved/></span>:null
}
