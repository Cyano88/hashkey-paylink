# Seller subaccounts

Marketplace owners open Tools, choose their marketplace, then choose Sellers and Add seller. The seller signs in with their verified Pocket email, opens Business Home and reviews the invitation. Invitations are shown in Pocket only. There is no manual code or email delivery.

## Server integration

Send POST /api/marketplace/v1/subaccounts with an authorised marketplace:create credential on your server and a JSON body.

```json
{"name":"Example Shop","email":"seller@example.org","settlement":"wallet_usdc","commissionBps":250}
```

The response includes data.sellerId and data.status. Keep the returned ID. An identical request for the same marketplace and email returns the same record until expiry. Pending invitations expire after seven days. Request creation again after expiry to issue a new ID. A declined invitation is closed. Changed terms require review. Never send API keys to a client.

The seller accepts in Pocket Business. Connection permits access to that seller's earnings and verification status under the existing marketplace rules. It does not approve a withdrawal. Existing seller IDs and their balances remain separate. Google-only identities without a verified linked email do not receive invitations.

## Allocations

Use the connected seller ID for both seller and platform allocations. Submit explicit allocations in the existing payment API. For a 10 USDC allocation at 250 basis points, submit 9.75 USDC for the seller and 0.25 USDC for the platform. Compute commission per seller on gross micro-USDC, rounding down to whole micro-USDC. Omit zero commissions. The platform commission is independent of processing fees. Avoid mixing legacy and new IDs on a payment.

The seller route is wallet_usdc for a verified USDC wallet on Base or cash_balance for a verified bank beneficiary. Commission uses the marketplace owner's verified Base wallet. Wallet beneficiaries must also match the corresponding Pocket payment wallet. The existing beneficiary setup, live access, release and payout controls still apply. A destination choice does not register an account number, add a wallet or initiate a payment.
