# Pocket Predict order audit

27 December 2026 - Native Pocket and shared Pocket API

**Release decision - hold the provider switch.** Discovery, account reads, and transfer history are separate from order execution. Never point the World order handler at a Polymarket ID.

## Evidence

- Public read pass over 17 active rounds, both outcomes, both sides, 100 shares per check. After the tick compatibility fix, 33 buy and 33 sell depth checks succeeded. One buy and one sell lacked depth. These are point-in-time reads, not transactions or predictions of fill success.
- One live BTC 15-minute book returned a 0.01 tick while the market and dedicated tick endpoint returned 0.001. Require prices valid under both schedules. Do not silently round a user's limit.
- The server review now accepts a buy principal in pUSD or a sale quantity in shares. Each input uses six-decimal base units and two-decimal entry increments. Buy principal excludes fees. The review reserves the full fee rate as an upper bound. Show the actual estimated fee separately from the maximum debit. Never convert a gross spending cap into principal without reserving fees.
- Read-only second pass using 10 pUSD buys and 10-share sells. Across 17 markets, 33 buy and 33 sell checks passed. One buy and one sell lacked depth. No exchange orders were submitted.
- The isolated signing adapter round-tripped both sides through JSON, viem and ethers with disposable test wallets. Its 90-second local deadline ends earlier if the market closes. This is a Pocket guard only. The signed order is not time-limited on chain by a local deadline. Never log or return a wrapped signature to the device. Recheck the original intent and price immediately before submission.
- The active Pixel uses World. PocketBitcoinPrediction disables PM order entry and PocketPredictionsPage rejects legacy quotes for PM tickers. The Solana order handler cannot sign a Polygon order.
- The market account's earlier read returned 0.10 pUSD and required approval. That snapshot does not prove permission to sell any outcome.

## Acceptance checklist

| Stage | Buy | Sell | Verification |
|---|---|---|---|
| Market identity | Resolve exact Up or Down position ID | Same condition and held position ID | Public reads and fixtures. Never use the opposing token or next round. |
| Price and depth | Walk asks from lowest price | Walk bids from highest price | Tested with both share and pUSD inputs. Validate again before sign. Cap fee-inclusive spend and floor net proceeds. |
| Funds | pUSD less open buy commitments | Matching conditional V2 shares less open sell commitments | Server-side signed GETs tested with fixture credentials. No client-supplied wallet or spender. |
| Permissions | Exchange allowance on pUSD | PositionManager approval for the V2 exchange | Offline relay batches match the native adapter. Require explicit permission consent, then a fresh review. From Dec 29 partial pUSD allowances are insufficient per [Polymarket](https://docs.polymarket.com/trading/wallets-auth). Live relay, consent UI, allowance refresh and recovery remain unverified. |
| Location | Verify end-user access before order entry | Respect venue policy for closing positions | A standalone Worker signs location and a request digest. A synthetic live check passed from the development machine. Verify the device, account eligibility and execution venue separately. |
| Signing | Exact spend, limit, expiry and outcome | Exact shares, price floor, expiry and outcome | Type 3 and V2 exchange domain v3 verified offline. Live Circle challenge and trading authorization still pending. Circle sign-in proof and bridge signatures are not trade approvals. |
| Submission | One immutable request per user intent | Same | Local journal and authenticated FOK transport tested offline. One POST per reviewed ID. Rechecks eligibility, price, wallet and funds before submission. Lost responses use order-hash lookup only. No live route yet. |
| Fills | Deduct actual spend and credit matched shares | Deduct filled shares and credit actual net pUSD | Fixture tests link confirmed taker fills to the journal by order hash, market, side, asset, wallet and matched quantity. This verifies venue fills only. Fee-inclusive debits and net credits still need independent verification. Never show success from HTTP 200, approval or balance movement alone. |
| Portfolio | Open position, basis, P&L | Remaining shares and realized P&L | Read-only positions wired. No active per-position sell action. No verified new fill or partial exit. |
| Activity and receipts | Show executed shares and paid value | Show executed shares and net proceeds | Latest 100 account events plus Pocket transfers. Needs complete pagination and verified fee interpretation. Group fills by actual order ID. Do not infer order identity from amount or hash alone. |
| Relaunch and notifications | Resume outstanding orders in background | Same | The durable queue adds and removes IDs atomically with checking status. Portfolio load checks at most two outstanding IDs without replay. No scheduled worker or live notification verification. Verify one push and one receipt, including across devices and restarts. |

## Recovery boundaries

- The journal persists the server intent and order hash, never the raw signature. The device must preserve the same intent ID across retries. A second review has a different ID.
- A crash after journal reservation but before the POST can leave a checking record without a venue order. Missing orders and ambiguous rejections require resolution, never automatic replay.
- Tests use an in-memory atomic store with serialized rows and simulated exchange responses. Test the real PostgreSQL lock across processes before enabling. Verify the authenticated venue response schema, pagination, rounding and rejection codes.

## Local trading controls (27 December 2026)

- Keep POCKET_PM_ORDERS and VITE_POCKET_PM_ORDERS off during validation. The dedicated scripts/pocket-polymarket-edge.mjs Worker and origin need the same separate POCKET_PM_EDGE_SECRET. Never put the secret in the app. The app posts only a 64-character digest to pocket-pm-location.onojacyano.workers.dev/v1/location. The origin checks the method, path, nonce, bearer, approval, body and proof freshness. Never forward Circle or Privy credentials to the Worker. Do not replace an existing Worker or use stock credentials.
- The signed edge location is an IP-based signal. It does not establish age, residency, legal eligibility or exchange acceptance. Recheck the official rules before release. Pocket mirrors frontend close-only for IE, JP, NL and KR. Sports-only restrictions are outside this crypto market list. Unknown or unauthenticated location must fail closed. Validate the provider's geoblock endpoint from the end-user network before switching. No location overrides or proxy rerouting.
- Max checks open reservations and uses a conservative upper bound for fees. Max remains subject to book depth, live minimum, price and permissions. Background recovery requires an authenticated Portfolio visit. Pre-index attempts, permissions and absent exchange acknowledgments still need recovery testing. Verify atomic queue updates on real PostgreSQL and confirm the status on a second device.

## Before enabling

Test first-time approval, returning accounts, refusal and close-only accounts, stale/empty books, below-minimum and Max, quote expiry, cancellation at PIN and Circle, double taps, dropped acknowledgements, partial fills, changes in tick, resolution during review, delayed settlement, and reconciliation after relaunch. Verify a user-approved buy followed by a sale on the actual Pixel, including receipt, wallet credit and notification. Preserve World history and withdrawals separately.

## Provider references

- [Orders and signing](https://docs.polymarket.com/trading/place-orders)
- [Fee basis](https://docs.polymarket.com/trading/fees)
- [Position ledgers](https://docs.polymarket.com/concepts/positions-tokens)
- [Geographic restrictions](https://docs.polymarket.com/api-reference/geoblock)
- [Order response errors](https://docs.polymarket.com/resources/error-codes)

## Confirmed trade history

- Store one receipt per order hash in the same transaction that removes the pending ID. Only confirmed fills contribute to quantity and gross value. Show order time and all transaction IDs. Do not infer paid fees or net proceeds from the quoted price.
- Main Activity and Portfolio share the latest 100 journal receipts. Suppress matching public rows only when the entire transaction, condition, asset, outcome, side and share quantity reconcile. A partial API page or ambiguous provider match can still leave separate rows.
- Push uses the existing delivery claim and order ID with ten-minute expiry from order creation. Test concurrent workers, PostgreSQL writes, actual APNs and Firebase, net balance and receipt navigation on the Pixel before launch. Chrome tests use simulated order and permission responses.

## Polygon settlement proof

Confirmed ExchangeV3 taker fills are journaled while awaiting Polygon finality. For each unique hash, verify the order hash, deposit wallet, exact position ID, side, quantities, pUSD movements and ERC-1155 movements against OrderFilled and OrdersMatched. Apply the fee once to arrive at net paid or received. Only matching proof promotes a fill to Activity and notifications. Missing or ambiguous evidence stays checking, including multiple unrelated movements affecting the same wallet within one transaction. No new submission on recovery.

Public Polygon buy and sell samples are pinned in scripts/pocket-polymarket-settlement.test.mjs. These are historical public transactions, not orders placed by Pocket. Confirm production RPC finality support, authenticated CLOB field mapping and the real wallet balance on both sides before release. No live signing, claims, notifications or deployment tested here.
