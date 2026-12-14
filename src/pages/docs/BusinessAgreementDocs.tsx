import { DocPage, DocHeader, Section } from './components'
import { agreementVersion, businessClauses, termsUrl, privacyUrl } from '../../developer/businessAgreement'

export default function BusinessAgreementDocs() {
  return (
    <DocPage>
      <DocHeader
        title="Hash PayLink Business Agreement"
        description="This agreement is between Hash Technologies Limited (RC 9864431) and the business named in the verification application. The acceptance record identifies the business and the scope of its payment services."
        badge={'Version ' + agreementVersion}
      />
      <p>
        An authorised representative accepts this agreement when submitting the application in the developer dashboard.
        Open Business verification there to download the version your business accepted.
      </p>
      {businessClauses.map(([title, body], index) => (
        <Section key={title} title={`${index + 1}. ${title}`}>
          <p>{body}</p>
        </Section>
      ))}
      <p>
        Read the <a className="underline" href={termsUrl}>Terms and Conditions</a> and
        the <a className="underline" href={privacyUrl}>Privacy Policy</a>.
      </p>
    </DocPage>
  )
}
