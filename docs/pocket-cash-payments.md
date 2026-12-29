# Pocket Cash payment architecture

## Personal first

Keep Digital assets. Introduce Naira bank transfer in Personal > Add cash after verification. Keep USD account unavailable pending a verified provider. A temporary payment account must never be presented as a reusable personal account.

1. Create one authenticated funding intent. Resolve the user's Circle wallet and Gateway beneficiary on the server. Bind the quote, refund details, expiry and provider reference to that intent. Never accept a link's payout address for Personal credit.
2. Before payment show the exact naira amount, rate, combined Fee, estimated Pocket Cash and expiry. Check the existing Add cash minimum against the applicable quote and provider limits. Do not apply a Business processing fee.
3. Present the order-specific bank instructions. Match verified provider status and actual Base USDC delivery. A screenshot, a callback alone or a changed wallet balance cannot establish payment.
4. Continue with the existing Base USDC to Arc Gateway deposit using the verified proceeds. Keep any required Circle approval explicit. After cancellation or interruption, resume with Finish adding cash. Never request a second bank payment for delivered funds.
5. Only verified Gateway credit completes Cash added. Persist each transition, deduplicate provider events and onchain credits, and emit one customer receipt and notification. Reconcile late payments, mismatches and refunds against the original order. Never retry a debit with unknown outcome.

## Nigerian payer verification

Keep bank funding unavailable until the backend has an approved way to obtain a verified, typed ID for the authenticated payer. Never send a placeholder, a provider reference or an untyped secondary ID.

- [Paycrest on-ramp customer KYC](https://docs.paycrest.io/implementation-guides/sender-api-integration) requires a legal name, birth date and an 11-digit Nigerian BVN or NIN. The refund bank account must belong to the customer.
- [Smile Nigeria coverage](https://docs.usesmileid.com/id-coverage/verify-with-id-number/nigeria) lists the original ID number as absent from BVN and NIN V2 results. [Biometric webhook fields](https://docs.usesmileid.com/developer-resources/essentials/verification-webhooks/webhook-types/biometric-kyc) do not promise a specific type for the secondary number. Replaying a webhook does not expand its fields.
- Pocket v1 and v3 records retain a name and identity match value. Neither supplies both the date of birth and the ID number. Do not replay production callbacks just to probe for data.
- Prefer a provider-supported verification reference if Paycrest confirms support. Otherwise collect the required ID explicitly in Personal bank funding, independently verify it against the signed-in customer's existing identity, and disclose sharing with Paycrest. Do not persist raw identifiers in logs, analytics, order records or client storage. Reuse across transfers needs a separately approved secure storage or tokenization path.

## Business next

XPay QR, payment links and API checkout are ways to open an order. Pocket Cash and bank transfer are payment methods. USD bank payment remains conditional on provider readiness. Display currency is a preference, independent of the USDC settlement amount.

- Pocket Cash payment authorizes a single debit from the customer's available balance.
- Bank payment settles the merchant order directly through a separately verified Business route. No buyer top-up or second purchase. Confirm provider support for merchant collections and third-party payers before enabling.
- Reuse quote, matching, recovery and receipt logic. Keep beneficiaries, ledger entries and permissions separate. Allocate merchant or seller proceeds, marketplace commission and Hash PayLink revenue once. Never count pending funds as withdrawable.
- Bank and wallet withdrawals are separate payout actions.

## Release checks

Verify a controlled NGN order, actual Base delivery, Circle approval and Gateway credit. Exercise duplicate events, expiry, short or excess payment, cancellation, delayed credit, restart and refund. Confirm one activity row, receipt and notification and no cross-account credit. Test Business separately before activation.

## Optional deposit identity rollout

The independent flags POCKET_NAIRA_FUNDING and POCKET_NAIRA_ENROLLED_SELFIE default off. Keep them off until provider testing and approval of the consent, retention and deletion process. Configure POCKET_NAIRA_ID_KEY as an independent random 32-byte secret encoded in hex in the backend secret manager. Back it up before enabling. Replacing the active key without a migration makes previous records unreadable. Never reuse wallet, signing, Smile or merchant keys.

New Nigerian Basic applicants can opt into NIN binding at the first session. The [Smile token API](https://docs.usesmileid.com/api-reference/set-up/access) binds the submitted number to the verification. For returning eligible V3 users, Pocket uses the stored Smile user ID only. Confirm the partner account and user enrollment support this mode before activation. No re-enrollment or silent camera fallback. A failed deposit check leaves bank transfer KYC intact. Legacy users without the required provider binding remain unavailable for this method.

The bank proof is encrypted in the KYC record. Pending evidence is usable for at most 24 hours. Expiry is not deletion. The existing reconciliation scheduler purges expired pending proofs in batches of 100 on the primary database. Run scripts/pocket-gateway-lab/naira-retention.test.mjs with the PGlite fixture before release. Independently confirm backup retention and the deletion process for verified records before rollout. Keep request-body logging disabled. Exercise revocation and key recovery, then test a consented provider order and verified delivery before making funding visible.
