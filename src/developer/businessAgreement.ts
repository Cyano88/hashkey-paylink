import {requiredCompanyDocumentSlots,type BusinessApplication,type VerificationDocument} from './verificationTypes.js'

export const agreementVersion = '2026-12-14'
export const termsUrl = 'https://docs.hashpaylink.com/docs/terms'
export const privacyUrl = 'https://docs.hashpaylink.com/docs/privacy'
export const areas = ['Business details','Company documents','Beneficial owners'] as const

export const businessClauses = [
  [
    "Business verification",
    "The person accepting for the business must have authority to bind it. Provide accurate company, ownership and settlement details. Tell us promptly about material changes. We may request updated evidence or restrict an affected service while we check it."
  ],
  [
    "Payment services",
    "Hash Technologies Limited provides Hash PayLink software and payment routing for eligible services. Verification does not guarantee live access. Availability depends on the approved service, location, provider and applicable limits."
  ],
  [
    "Merchant responsibilities",
    "Describe goods, prices, delivery and refund terms accurately. Fulfil lawful orders and handle customer complaints. Verify the amount, asset, recipient and final payment status before releasing goods. A redirect or screenshot alone is insufficient."
  ],
  [
    "Marketplace responsibilities",
    "When operating a marketplace, identify sellers and keep accurate records of their entitlements. Explain fees and release conditions. Send payouts only to authorised recipients. Do not use a direct merchant integration to collect on behalf of undisclosed third parties."
  ],
  [
    "Fees and settlement",
    "Review charges, rates and the settlement destination before confirming instructions. Bank and network settlement times may vary. Check unresolved orders before retrying. A completed blockchain transfer may be irreversible. Honour applicable refund obligations."
  ],
  [
    "Security and compliance",
    "Protect credentials, limit staff permissions and report suspected misuse promptly. Use the service only for lawful activity. Provide evidence reasonably needed for verification, fraud investigations or payment reconciliation through approved secure channels."
  ],
  [
    "Personal information",
    "Provide personal information only when authorised. Give affected people appropriate privacy information. Use customer and seller records only for authorised purposes and protect them against unauthorised access."
  ],
  [
    "Restrictions and termination",
    "We may restrict access for security, legal or eligibility reasons. A business may stop using the service. Ending access does not cancel outstanding payment, refund, record retention or dispute obligations."
  ],
  [
    "Responsibility and disputes",
    "Each party remains responsible for its own obligations. Nothing here limits rights or liability that cannot lawfully be excluded. Contact support@hashpaylink.com with the payment or application reference to raise a concern. Never include passwords, PINs or wallet secrets."
  ],
  [
    "Acceptance and updates",
    "This agreement supplements the Hash PayLink Terms of Service. The Privacy Policy describes our use of personal information. We will present material changes for fresh acceptance before a new submission. The version accepted with each submission remains on record."
  ]
] as const

export function businessAgreement(company:string,marketplace:boolean) {
  return [
    'Hash PayLink Business Agreement',
    'Version '+agreementVersion,
    'Hash Technologies Limited (RC 9864431) and '+company.trim(),
    marketplace?'Scope includes marketplace payments.':'Scope covers direct merchant services.',
    ...businessClauses.map(([title,body],index)=> (index+1)+'. '+title+'\n'+body),
    'Terms of Service: '+termsUrl,
    'Privacy Policy: '+privacyUrl
  ].join('\n\n')
}

export function verificationIssues(a:BusinessApplication,docs:VerificationDocument[],now=new Date()){
  function company(){
    for(const [key,label] of [['companyName','legal company name'],['tradingName','trading name'],['phone','phone number'],['address','registered address'],['registrationNumber','registration number'],['description','business description']] as const)
      if(a[key].trim().length<2)return 'Enter your '+label+'.'
    if(!/^[A-Z]{2}$/.test(a.country))return 'Choose your registration country.'
    try{const url=new URL(a.website);if(url.protocol!=='https:'||url.username||url.password)throw Error()}catch{return 'Enter a valid HTTPS website.'}
  }
  const has=(slot:string)=>docs.some(d=>d.slot===slot)
  function owners(){
    if(!a.owners.length||!a.owners.some(o=>o.controlPerson))return 'Add at least one person authorized to act for the business.'
    let total=0
    for(const [index,o] of a.owners.entries()){
      const person='Person '+(index+1)+' - '
      if(!o.fullName.trim()||!o.address.trim()||!o.idType||!o.idNumber.trim()||!/^[A-Z]{2}$/.test(o.issuingCountry)||o.pep===null)return person+'Complete the identity and political exposure details.'
      const birth=new Date(o.birthDate+'T00:00:00Z'),adult=new Date(now)
      adult.setUTCFullYear(adult.getUTCFullYear()-18)
      if(!/^\d{4}-\d{2}-\d{2}$/.test(o.birthDate)||!Number.isFinite(birth.getTime())||birth.toISOString().slice(0,10)!==o.birthDate||birth>adult||birth.getUTCFullYear()<1900)return person+'Enter a valid date of birth. Representatives must be at least 18.'
      if(!/^\d+(\.\d{1,2})?$/.test(o.ownership)||Number(o.ownership)>100||(!o.controlPerson&&!o.director&&Number(o.ownership)===0))return person+'Enter a valid ownership percentage.'
      total+=Number(o.ownership)
      if((o.bvn&&!/^\d{11}$/.test(o.bvn))||(o.nin&&!/^\d{11}$/.test(o.nin)))return person+'BVN and NIN must contain 11 digits when provided.'
      if(!has('owner-id:'+o.id))return person+'Upload a government-issued ID.'
      if(!has('owner-address:'+o.id))return person+'Upload proof of residential address.'
    }
    if(total>100.001)return 'Total ownership cannot exceed 100%.'
  }
  return [company(), requiredCompanyDocumentSlots.every(has)?undefined:'Upload the required business documents to continue.', owners()]
}