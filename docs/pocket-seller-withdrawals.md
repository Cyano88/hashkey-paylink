# Pocket Business seller withdrawals

The authenticated seller endpoint supports linked Pocket subaccounts. A seller can withdraw only released Base USDC to an active verified beneficiary matching their assigned settlement method. Platform commission, pending funds, funds reserved for a payout or refund, paid funds and other sellers' allocations are excluded. Reserved funds do not imply a dispute.

Both wallet and bank payouts must deliver at least 1.00 USDC net of fees, before currency conversion. This policy also applies to the marketplace API. It does not change purchase or refund limits.

## Enabling a marketplace

1. Verify marketplace approval and explicit authorization for seller-initiated payouts. Enable the existing payout worker and confirm custody, backing, provider configuration and destination checks for that route.
2. Configure the dedicated credential in the backend secret manager under `MARKETPLACE_SELLER_PAYOUT_KEY_<projectId>` using the exact project ID, including its dev_ prefix. The credential must be a valid live project credential with payout authority. The existing resolver may grant broader capabilities to this credential, so keep it isolated and rotate it separately. Never send it to a seller, embed it in the app or add it to a tracked file.
3. Confirm availability using a linked seller with a verified bank or wallet destination. Confirm a single controlled payout only with the seller's approval. Verify reservation, final receipt, updated balance, failure recovery and worker reconciliation before a wider rollout.
4. To stop new seller withdrawals, remove the project configuration. Monitor existing reservations separately.

## Request lifecycle

POST /api/marketplace/seller/withdrawals uses a Pocket bearer session. Each request includes projectId, sellerId and action. Options returns eligible destinations. Quote accepts an amount and beneficiaryId. Confirm accepts the server-issued intent ID and a one-time Pocket approval in x-pocket-payment-approval. No client-provided role, address, payment ID or quote ID is accepted.

A submitted response indicates reservation. Check the recorded operation before treating a payout as settled or retrying an ambiguous request. Bank and wallet execution remain with the existing marketplace workers.

## Local verification

Run `node --import tsx scripts/marketplace-seller-withdrawal-smoke.mjs` and `node --import tsx scripts/marketplace-withdrawal-policy-smoke.mjs`. These use simulated balances and do not execute live payouts.
