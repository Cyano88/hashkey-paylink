# Pocket Predict order audit

27 December 2026 - Native Pocket and shared Pocket API

**Release decision - hold the provider switch.** Discovery, account reads, and transfer history are separate from order execution. Never point the World order handler at a Polymarket ID.

## Evidence

- Public read pass over 17 active rounds, both outcomes, both sides, 100 shares per check. After the tick compatibility fix, 33 buy and 33 sell depth checks succeeded. One buy and one sell lacked depth. These are point-in-time reads, not transactions or predictions of fill success.
- One live BTC 15-minute book returned a 0.01 tick while the market and dedicated tick endpoint returned 0.001. Require prices valid under both schedules. Do not silently round a user's limit.
- The current backend accepts only a share quantity in six-decimal base units for orderCheck. The app enters pUSD on Buy. The conversion from a maximum spend to a bounded share order is still required. Do not interpret pUSD as shares.
- The active Pixel uses World. PocketBitcoinPrediction disables PM order entry and PocketPredictionsPage rejects legacy quotes for PM tickers. The Solana order handler cannot sign a Polygon order.
- The market account's earlier read returned 0.10 pUSD and required approval. That snapshot does not prove permission to sell any outcome.

## Acceptance checklist

| Stage | Buy | Sell | Verification |
|---|---|---|---|
| Market identity | Resolve exact Up or Down position ID | Same condition and held position ID | Public reads and fixtures. Never use the opposing token or next round. |
| Price and depth | Walk asks from lowest price | Walk bids from highest price | Tested for a fixed share size. Validate again before sign. Cap fee-inclusive spend and floor net proceeds. |
| Funds | pUSD less open buy commitments | Matching conditional V2 shares less open sell commitments | Server-side signed GETs tested with fixture credentials. No client-supplied wallet or spender. |
| Permissions | Exchange allowance on pUSD | PositionManager approval for the V2 exchange | Read checks only. Approval creation, confirmation and refreshed exchange allowance remain unverified. |
| Location | Verify end-user access before order entry | Respect venue policy for closing positions | Missing on the new execution path. Never infer eligibility from the backend IP alone or from closed-only status. |
| Signing | Exact spend, limit, expiry and outcome | Exact shares, price floor, expiry and outcome | Deposit-wallet signature type 3 and correct exchange domain required. Circle sign-in proof and bridge signatures are not trade approvals. |
| Submission | One immutable request per user intent | Same | Missing. Journal before submission. Recheck quote after PIN and Circle delays. A lost response requires lookup before retry. |
| Fills | Deduct actual spend and credit matched shares | Deduct filled shares and credit actual net pUSD | Missing. Separate rejected, delayed, partial, matched, failed settlement and final credit. Never show success from HTTP 200, approval or balance movement alone. |
| Portfolio | Open position, basis, P&L | Remaining shares and realized P&L | Read-only positions wired. No active per-position sell action. No verified new fill or partial exit. |
| Activity and receipts | Show executed shares and paid value | Show executed shares and net proceeds | Latest 100 account events plus Pocket transfers. Needs complete pagination and verified fee interpretation. Group fills by actual order ID. Do not infer order identity from amount or hash alone. |
| Relaunch and notifications | Resume outstanding orders in background | Same | No order journal or fill notification pipeline yet. Verify one push and one receipt, including across devices and restarts. |

## Before enabling

Test first-time approval, returning accounts, refusal and close-only accounts, stale/empty books, below-minimum and Max, quote expiry, cancellation at PIN and Circle, double taps, dropped acknowledgements, partial fills, changes in tick, resolution during review, delayed settlement, and reconciliation after relaunch. Verify a user-approved buy followed by a sale on the actual Pixel, including receipt, wallet credit and notification. Preserve World history and withdrawals separately.

## Provider references

- [Orders and signing](https://docs.polymarket.com/trading/place-orders)
- [Fee basis](https://docs.polymarket.com/trading/fees)
- [Position ledgers](https://docs.polymarket.com/concepts/positions-tokens)
- [Geographic restrictions](https://docs.polymarket.com/api-reference/geoblock)
- [Order response errors](https://docs.polymarket.com/resources/error-codes)
