# Pocket by Hash PayLink · Market Pulse

[Open Pocket](https://pocket.hashpaylink.com) · [CoinGecko Consumer Apps track](https://superteam.fun/earn/listing/long-tail-consumer-apps-with-coingecko-data) · [Data provided by CoinGecko](https://www.coingecko.com/en/api)

**SOL was up 0.67% in an hour and down 2.08% over the day.** Both numbers were true when we recorded Pocket. A single green price change would have told only half the story.

People open Pocket to send money, pay suppliers and buy airtime. Someone who already reads a forex chart can use the same habits here. Pick a time window, check how far the price moved and see whether trading activity changed before deciding whether to participate.

### Try it without moving money

1. Sign in to [Pocket web](https://pocket.hashpaylink.com). Open **Services → Predict the market**. Prediction markets are for adults 18+ where available. Gamble responsibly.
2. Search for **SOL** and open an available round. Compare the live price with the price to beat. Open **Market pulse**, drag across the chart and switch between **1h** and **24h**.
3. Scroll to **Price movement** and **Market activity**. Compare the five-minute move with a typical move and check volume. Return to **How it resolves** for the precise rule World uses. Market availability and prices change.
4. Open **Services → Stocks**. Watch the volume-ranked ticker, then select **NVIDIA** and compare the **1M** and **6M** charts for NVDAx, a tokenized instrument.

| Prediction markets | SOL price history | Movement and volume | Tokenized stocks |
| --- | --- | --- | --- |
| ![Pocket markets and the CoinGecko price ticker](examples/pocket-market-pulse/screens/markets.png) | ![SOL chart with a 24-hour range and price to beat](examples/pocket-market-pulse/screens/sol.png) | ![Five-minute, hourly and daily changes, typical move and trading volume](examples/pocket-market-pulse/screens/activity.png) | ![Trending stock tokens sorted by volume](examples/pocket-market-pulse/screens/stocks.png) |

Captured on a Pixel on 15 December 2026. The figures are historical examples. [Market data by CoinGecko](https://www.coingecko.com/en/api).

### What we built from 1 December 2026

Pocket already handled everyday payments. The new feature for Long Tail is **Market Pulse and market discovery** inside Pocket. We added the scrolling crypto prices, interactive price history, movement and volume comparisons, and the volume-ranked tokenized stock ticker. The World integration is the prediction venue. This entry focuses on the new data tools that help a user evaluate a market before opening an order.

### How CoinGecko API is used

| What users see | How it works |
| --- | --- |
| Crypto price strip | [Market tape](api/pocket/market-tape.ts) requests USD prices and 24-hour changes together from `/simple/price`. It filters out invalid and stale quotes. |
| Market Pulse chart | [Price history](api/pocket/market-pulse.ts) combines one-day and seven-day `market_chart` data. [Live updates](api/pocket/market-pulse-stream.ts) share a CoinGecko WebSocket across active crypto charts, with a REST fallback. |
| Typical move and volatility | Pocket calculates the median absolute five-minute price move. It compares the last hour's swings with earlier hours and omits metrics when samples are insufficient. Volume compares the latest rolling 24-hour total with the reading a day earlier. |
| Trending stocks | [Stock discovery](api/pocket/xstocks-volume.ts) matches CoinGecko IDs and symbols from `/coins/markets`, rejects stale rows and ranks supported tokens by global 24-hour volume. Stock execution quotes come from a separate service. |

### How Solana is used

World powers prediction markets on Solana. Pocket checks the selected outcome and payment mints against the reviewed quote, requests wallet approval and [submits a signed Solana transaction](api/pocket/world-prediction-order.ts). [Reconciliation](api/pocket/world-prediction-reconciliation.ts) checks chain status and balance changes before reporting a fill. World defines the outcome under each market's rules. CoinGecko supplies independent context. Tokenized stock trading uses X Layer.

### Run the data demo locally

Use Node.js 24. The read-only example imports the production calculation and ranking functions directly. It needs no wallet, login, package installation or API key.

```sh
git clone --branch release/pocket-coingecko-1215 --single-branch https://github.com/Cyano88/hashkey-paylink.git
cd hashkey-paylink
node examples/pocket-market-pulse/demo.mjs
```

The default run uses clearly labeled synthetic inputs. For fresh SOL history and token volume, create a local `.env` using the blank `COINGECKO_PRO_API_KEY` entry in [.env.example](.env.example). Supply your own Pro key and run `node --env-file=.env examples/pocket-market-pulse/demo.mjs --live`. This makes read-only provider requests. Keep the key server-side.

To exercise caching, stale data, provider failures and asset identity with fixtures, run these commands from the repository root.

```sh
npm ci
node --import tsx scripts/pocket-market-pulse-test.ts
node --import tsx scripts/pocket-market-tape-test.ts
node --import tsx scripts/pocket-stock-volume-test.ts
```

The hosted app is the interactive demo. Running the full wallet stack locally also requires separate authentication, wallet and provider credentials.

---

# Hash PayLink

Programmable USDC payment infrastructure for hosted checkout, Telegram workflows, PolyDesk, Pocket, retail POS, Arc agreements, and agent commerce.

Hash PayLink is non-custodial. Payment links encode the checkout state, funds settle on-chain to recipient wallets or dedicated escrow contracts, and verified activity can be archived to 0G for durable proof records.

## Live Surface

| Surface | What it does | Route |
|---|---|---|
| Foundation | Public overview of what Hash PayLink powers | `https://hashpaylink.com` |
| App | Create and request USDC payment links | `/app` |
| Checkout | Hosted payer checkout | `/pay` |
| Telegram dashboard | Create requests, open PolyDesk, and manage agents from chat | `/telegram/payment-links` |
| PolyDesk | Fund Polymarket, track positions, receive alerts, and ask LP Scout | `/polymarket` |
| Retail POS | Country-aware static QR checkout, starting with Nigeria | `/app` |
| Agent Commerce | Agent wallets, x402 receipts, paid helper access, and 0G-verifiable activity | `/agent` |
| Developer docs | Hosted checkout SDK and API docs | `/docs` |

## Current Product Modules

- **Payment Links:** Create fixed or flexible USDC requests, share links or QR codes, and track multi-payer collections.
- **Retail POS:** Country-first checkout with Nigeria live, Kenya and Ghana reserved for verified local wallet or payout partners.
- **PolyDesk:** Polymarket funding, portfolio tracking, alerts, LP Scout, World Cup scores, and market context from Telegram.
- **Arc Agreements API:** Fixed, progressive, and milestone agreement infrastructure used by the standalone HashPayStream product.
- **Agent Commerce:** Buyer/seller agent dashboards, Circle wallet mapping, x402 payments, and agent activity receipts.
- **0G Proof Layer:** Payment and agent activity records can be archived to 0G Storage and anchored on 0G Mainnet.

## Infrastructure Stack

| Layer | Usage |
|---|---|
| Circle USDC / wallets | USDC settlement and wallet sessions where supported |
| Privy | Email sign-in and user session layer |
| Paycrest | Base USDC to NGN POS payout routing through verified Paycrest senders/providers |
| Arc Network | Agreement escrow, lifecycle reconciliation, and agentic payment testing |
| 0G Storage | Durable payment and agent activity proof records |
| Polymarket public APIs | PolyDesk portfolio, market, score, and LP context |
| Postgres | Durable app state on Render for payment receipts, agent/helper state, POS profiles, Arena rooms, Privy/Circle mappings, and PolyDesk settings |

Use “built with” or “infrastructure stack” language unless a formal partnership is explicitly approved.

## Routes

```txt
/                         Foundation page
/app                      Create Hash PayLink app
/pay                      Hosted checkout
/dashboard                Multi-payer dashboard
/telegram/payment-links   Telegram dashboard
/polymarket               PolyDesk entry
/agent                    Agent wallet/helper dashboard
/receipt/:activityId      x402/agent receipt
/docs                     Developer and product docs
```

## SDK

The current SDK is intentionally thin. It builds hosted Hash PayLink checkout URLs and renders React payment buttons. Wallet execution stays inside the hosted checkout so merchant apps do not duplicate relayers, smart-wallet sessions, or chain-specific payment logic.

```bash
npm install @hashpaylink/sdk
```

```tsx
import { PayLinkButton, buildPayLinkUrl } from '@hashpaylink/sdk'

export function InvoiceButton() {
  return (
    <PayLinkButton
      recipientEVM="0xYourMerchantAddress"
      network="base"
      amount="25"
      memo="Invoice #042"
    />
  )
}

const url = buildPayLinkUrl({
  recipientEVM: '0xYourMerchantAddress',
  recipientSolana: 'YourSolanaAddress',
  amount: '10',
  multiChain: true,
  memo: 'Order #1001',
})
```

No wallet providers, wagmi, or RainbowKit setup is required in the integrating app.

## 0G Proof Layer

0G is the verifiable memory layer for the Hash PayLink ecosystem.

| Surface | 0G usage |
|---|---|
| Multi-payer collections | Payer rows can be uploaded as JSON records and anchored through `PayLinkArchive` on 0G Mainnet |
| Organizer dashboards | Payment rows show archive status and proof metadata |
| Agent access | `/api/agent-verify` unlocks paid services after a valid proof exists |
| x402 receipts | Agent payment activity can be archived and linked to receipt pages |
| Arc agreement receipts | Confirmed agreement outcomes follow the same durable proof pattern |

Archive contract: `0x79a804C49e1E5EBC279A228Ab73a7570A0D0819a` on 0G Mainnet.

## Nigerian POS Off-Ramp

The first POS off-ramp is deliberately narrow: Nigerian merchants can add a verified bank account, customers pay Base USDC from Circle Smart Wallet, and Paycrest routes NGN to the merchant bank account. Hash PayLink does not custody the funds; it stores the POS intent, payer email/wallet, Paycrest order id, tx hash, and status for support and reconciliation.

Required server env:

```env
PAYCREST_API_KEY=
PAYCREST_API_SECRET=
NG_POS_BANK_ENCRYPTION_KEY=
DATABASE_URL=
```

Optional server env:

```env
PAYCREST_API_BASE=https://api.paycrest.io
PAYCREST_WEBHOOK_SECRET=
PAYCREST_SENDER_FEE_PERCENT=
PAYCREST_POS_STORE_KEY=hashpaylink:paycrest-pos-orders
NG_POS_STORE_KEY=hashpaylink:ng-pos-merchants
NG_POS_BANK_KEY_VERSION=local-v1
```

Webhook URL: `/api/paycrest-webhook`. Do not expose Paycrest keys with a `VITE_` prefix.

## Development

```bash
npm install
npm run typecheck
npm run build
npm run start
```

Render uses the committed frontend bundle in `dist/`. When frontend changes are ready for deployment, rebuild the bundle and force-stage `dist/` if it is ignored.

## Security Notes

- Never commit `.env`, private keys, wallet seed phrases, API keys, handoff files, or local session files.
- Do not add `VITE_` to private server keys.
- Hash PayLink does not custody merchant funds.
- Naira or fiat settlement should only be handled through verified licensed wallet or payout partners.

## Contact

- App: https://hashpaylink.com
- Telegram bot: https://t.me/HashPayLinkBot
- Support: support@hashpaylink.com
