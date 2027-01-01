# Hash PayLink sandbox MCP

The developer portal uses Streamable HTTP at https://developer.hashpaylink.com/api/mcp.
Deploy the portal, server, root lockfile and packages/mcp sources together.
The server runs from the root npm ci installation. No MCP package download is
required for portal users.

Codex: codex mcp add hashpaylink --url https://developer.hashpaylink.com/api/mcp
Claude Code: claude mcp add --transport http hashpaylink https://developer.hashpaylink.com/api/mcp
Cursor: open the install link in the developer portal or use the server URL.

Use a local public OAuth client with PKCE S256, a loopback HTTP callback with
an explicit port and state. Sign in on the developer domain and choose a
sandbox profile. Access tokens expire within an hour. Rotated refresh tokens
expire with the original grant after 30 days. Connected agents lists sandbox connections across the signed-in owner's profiles.
Disconnect removes one grant including its refresh token. Advanced > Disconnect all agents
invalidates existing hosted grants across profiles. No live payment access.
Keep request bodies, authorization headers and callback URLs out of logs.

Call get_started, then create_test_payment with a unique reference, title and
decimal string amount. Use the returned id with simulate_payment, get_test_payment,
release_earnings and simulate_withdrawal. For marketplace use Base USDC,
channel marketplace and commissionBps 250 for a 2.5% example. Reserve before
settling a test withdrawal. No tool issues credentials or moves real funds.

## Local development

Use Node 20.19 or later. Run npm ci at the repository root and again here.
Run npm test here. The tests use a loopback HTTP server and simulated identity
and storage. Run node server.mjs for an isolated, ephemeral stdio session.
The optional internal stdio --portal adapter uses HASHPAYLINK_TEST_KEY supplied
by the host environment. It is separate from hosted OAuth grants. Revoke its
key in Sandbox when finished. Never pass a key as an argument.

## Production handoff

prepare_render_setup only formats commands for the project and Render service
IDs provided by the caller. No production lookup, authorization, credential
or write is delegated to the agent. Use the separate CLI 0.4.0 flow documented
in ../cli/README.md from a trusted owner terminal. Never collect provider keys
in MCP arguments. The key issued to the backend cannot manage other keys.
