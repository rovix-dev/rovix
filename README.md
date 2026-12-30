<img src="public/logo.png" width="88" alt="Rovix">

# Rovix

Pay with stock on Base. Fund an AI agent with tokenized stocks you hold, such as NVDAc or AAPLc, and set its limits. It pays for APIs, AI models and MCP tools: in USDC by selling just enough, or in the stock itself where the seller takes it. USDC works too, and everything leaves a receipt, sealed on Base every hour.

## Token

$ROVIX is on Base at [`0x3F0cFcc1A9BC963279F9EdF23EBDfe9aE024cCCC`](https://basescan.org/token/0x3F0cFcc1A9BC963279F9EdF23EBDfe9aE024cCCC). Anything at another address is not ours. Holding it lowers the fees on payments and AI models. The levels are in `src/lib/token.ts`.

## Try it on your machine

Needs Node 22 or later. Starts a local chain, deploys the contracts, creates test USDC and opens the site.

```sh
npm install
npm run dev:local
```

The terminal prints a test wallet. Import its key into a browser wallet, open http://localhost:3000/app, and add `http://127.0.0.1:8545` (chain 31337) if the wallet asks.

## Put it online

1. Import this repository into Vercel and deploy it. The website and documentation work straight away.
2. Create a Postgres database (Neon or Supabase) and set `DATABASE_URL`. Turn on point-in-time recovery: credit payments that have not been collected exist only there.
3. Open `/setup` on the site, on a phone or a computer. Paste the wallet address that will be the admin, save the settings it shows into Vercel, and send 0.003 ETH on Base to the address it gives you. The page then deploys the contracts. No wallet has to be connected.
4. Redeploy. Open `/app`.

This runs on Base with real USDC. To rehearse first with free tokens, set `NEXT_PUBLIC_ROVIX_CHAIN=84532` for Base Sepolia. For steady traffic, set `ROVIX_RPC_URL` to your own Base endpoint, because the public one is shared and rate limited. Base's public endpoint refuses event queries, so Rovix reads those from other free endpoints and checks each event against its transaction receipt.

Every setting is described in [.env.example](.env.example). To deploy the contracts from a terminal instead, run `npm run contracts:deploy`.

## Open AI models

Set `ROVIX_MODELS_KEY` to a [Featherless](https://featherless.ai) key on pay-as-you-go, then redeploy. Its pricing page allows reselling on that plan. Keep credits on it: agents pay Rovix, and Rovix pays Featherless. To use another OpenAI-compatible service whose model list carries prices, set `ROVIX_MODELS_URL` too, and check its terms first: Rovix passes model access on to customers for money, which some services do not allow. OpenRouter's standard terms do not.

## What is here

| Folder | Contents |
|---|---|
| `contracts/src` | Accounts, stock vaults, credit reserve, settlement, revenue, buyback |
| `src/server` | Ledger, payment engine, chain sync, reconciliation, API |
| `src/console` | The owner's console |
| `src/app`, `src/components`, `src/content` | Website and documentation |
| `packages/sdk` | SDK for agents and for services |
| `packages/mcp` | MCP server |
| `docs` | [Architecture](docs/ARCHITECTURE.md) and decisions |

## Tests

```sh
npm test             # contracts, ledger, payments, API, SDK, MCP
npm run test:e2e     # the built site in Chrome, against a local chain
npm run test:setup   # first-run setup and the served packages
```

The system test runs on an embedded Postgres. Set `TEST_DATABASE_URL` to an empty database to use a real server.

## Status

What works, what is waiting on something outside, and what is planned is listed at `/docs/status` and in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md#status).
