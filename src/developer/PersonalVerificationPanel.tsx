import {usePrivy} from '@privy-io/react-auth'
import PocketKycPanel from '../pocket/components/PocketKycPanel'

export default function PersonalVerificationPanel(){
 const {getAccessToken,user}=usePrivy()
 const params = new URLSearchParams(window.location.search)
 const level = params.get('level') === 'advanced' ? 'advanced' : 'basic'
 return <div className="max-w-2xl">
  <h1 className="text-2xl font-semibold">Personal verification</h1>
  <p className="mt-3 text-sm leading-6 text-gray-500 dark:text-gray-400">
   {params.get('continueOnPhone') === '1'
     ? 'Use the same account you opened on your computer.'
     : 'Basic verification is enough for your personal account. We check for an existing verification first.'}
  </p>
  <PocketKycPanel key={user?.id} getAccessToken={getAccessToken} email={user?.email?.address??''} surface="developer" initialLevel={level}/>
  <footer className="mt-8 flex items-center justify-center gap-2 pb-2 text-xs font-medium text-gray-500 dark:text-gray-400">
   <span>Powered by</span>
   <span className="inline-flex rounded-md bg-white px-1.5 py-1">
    <img src="/smile-id-logo.svg" alt="Smile ID" width={68} height={20} className="h-5 w-auto"/>
   </span>
  </footer>
 </div>
}
