# Pocket stock location gate

Install worker.mjs as a Cloudflare Worker route on every API hostname used by mobile and web before enabling the origin guard. Cover /api/pocket/stocks/base/* and /api/pocket/xstocks/swap* without rewriting paths or Authorization. Confirm the Worker sees the customer connection ahead of any application proxy.

Set the same random secret (at least 32 random bytes encoded as hex) as POCKET_STOCK_EDGE_SECRET in Worker secrets and Render. Keep it out of clients and logs. Redact Authorization and x-pocket-stock-* headers. The Worker replaces supplied location headers. The origin rejects missing or invalid proofs and clock offsets over 30 seconds.

Verify in staging with preview requests only. The US and its territories, North Korea, Iran and Myanmar should return 403. Direct origin requests without a proof should return 503. Confirm a preview from a country outside this list reaches existing account checks on both mobile and web. Confirm cancellation and status remain available. Avoid deploying the origin in isolation.

This checks network location only. Preserve independent account and product eligibility controls.

Authenticated buy and sell previews require a valid signed location and linked Circle wallet. Sale return previews require verified ownership of a completed sale. No account allowlist is used. With sales disabled, these routes never create or execute orders.

Base sales default to off. Keep them off until the client can handle both Circle challenges, resume a pending order and check settlement, and all provider eligibility checks are in place. The server requires POCKET_BASE_STOCK_SALES=true and POCKET_BASE_STOCK_RECONCILIATION=true plus the edge secret. A successful sale settles in Base USDC. A return preview does not add proceeds to Pocket Cash. Disable new sales independently of reconciliation. Buys remain preview-only.
