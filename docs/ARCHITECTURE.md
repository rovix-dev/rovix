# Architecture

## The main decision

Money and permission live on Base. Speed lives off it. The server decides quickly, and the contract decides finally.

- An **owner** changes limits and moves money by signing transactions from their own wallet. The server has no endpoint for either.
- An **agent** signs each payment with its own key.
- The **server** checks, reserves, submits and records. It can refuse a payment. It cannot invent one.

```
owner's wallet --limits, funds--> RovixAccount <--signed payment-- RovixSettlement <-- server <-- agent
                                      |                                                  |
                                      +-- events --------------------------------------> ledger
```

## Contracts

| Contract | Job | Holds money |
|---|---|---|
| `RovixProtocol` | Opens accounts, points at the rest. The one address to configure | No |
| `RovixAccount` | One per customer. USDC and stocks, agents, limits, withdrawals | Customer USDC and stocks |
| `RovixReserve` | Credits, backed one for one | USDC behind credits |
| `RovixSettlement` | Submits batches, records receipt roots | No |
| `RovixRevenue` | Collected fees, deductions, 80/20 split | Fees |
| `RovixStocks` | Sells just enough of a listed stock to raise an exact amount of USDC. List, pools and feeds fixed at deployment, no admin | No |
| `RovixShares` | Opens a vault for each account, keeps the list of stocks with their feeds and pools, submits signed stock payments | Only fees taken in stock, until sold |
| `RovixVault` | One per account. Its stocks, and how many shares each agent may use. Reads owner, keys and limits from the account | Customer stocks |
| `RovixBuyback` | Buys and burns the token | Only the buyback share |

### Choices worth knowing

- **A purpose-built account, not a general smart wallet.** Limits here are a few numbers checked in one function, which is easier to review than a wallet with plugins. The owner can still be a smart wallet or multisig, because owner checks use `msg.sender` and sign-in supports ERC-1271 and ERC-6492.
- **Payments work without us.** Anyone can submit a signed payment at the standard fee.
- **Limits include the fee**, so the number an owner sets is the most they can lose.
- **Windows are fixed**: UTC days, and 30-day periods counted from 1 January 1970. Fixed windows cost less gas than rolling ones. Spending can bunch up around a boundary.
- **Batches skip failures, and refuse to run short of gas.** Otherwise gas estimation settles on an amount that makes a payment fail quietly.

## Five ways to pay, one set of limits

**Account.** The agent signs `Payment`. The server reserves, simulates, submits and waits for confirmation. The contract enforces every limit except service type and hold.

**Credits.** The agent signs a `Voucher`: a running total per payee. One claim pays any number of payments. Moving credits needs the agent's signature and the settlement contract together. The contract enforces only the total credits given to that agent. The server enforces the rest. Releasing credits takes 24 hours so providers can collect first.

What a provider relies on: until credits are collected, the provider trusts Rovix to submit the voucher. The amount at risk is what has built up since the last collection.

**Stock.** The agent signs `StockPayment`: a payment plus which stock and the most of it to sell. `RovixAccount` checks every limit, then `RovixStocks` buys the exact USDC from one fixed pool, spending no more than the smallest of what was signed, what the owner allowed, and the feed price plus the owner's slippage (3% unless changed, 10% at most). A feed older than four days stops sales.

**Vault.** The agent signs `SharePayment`: dollars, a stock, the most of it to use, and whether the payee gets the stock itself or USDC from a sale. `RovixVault` reads the agent's key, status, payees and limits from `RovixAccount` at that moment, adds what the account says was spent to its own count, and pays at the Chainlink price. The account cannot see the vault, so the other direction is the server's job. It stands beside the main contracts because replacing them would have moved everyone's money. The older `stock` rail, for a stock held in the account itself, still works.

**House Money.** `RovixSharesV2` and `RovixVaultV2` are the next version of the two above. They are built and tested but not live, and nothing on the site shows them until `SHARES.version` is 2. An owner can draw a line under a stock, in dollars. After every payment and AI charge the vault checks that what is left is worth the line at the feed price, and refuses otherwise. Stock that arrives raises the line by its worth when it is counted, which the vault does before each payment, the server does within minutes, and anyone can do. A withdrawal lowers it in proportion and needs no price, so a dead feed cannot block one. Stock that leaves any other way leaves the line where it is, which can only hold agents back.

To release it: set `version` to 2 and `address` to `SHARES_NEXT`, and put the address of the version before in `older`. The server deploys the contract itself. Vaults do not carry over. The console offers owners one step to move their stocks, and keeps reading the older contract's events.

An owner can use `act` to call another contract as the vault, for rights given to its address such as Quadra creator fees. The hub is out of reach of `act`, because it takes a vault's word for what was paid.

**AI models.** `src/server/models.ts` answers OpenAI's API at `/v1`. The most a call could cost is held in the ledger with the agent locked, the call is made, and the hold settles to the real price. Calls add up in `agent:<id>:ai` until `chargeModels` settles them in one transaction. That is the one thing Rovix can move without an agent's signature, so the contract confines it: only agents whose owner set `models`, only to `RovixRevenue`, only inside the same limits. `src/lib/router.ts` is `rovix/auto`.

What Rovix risks: an owner can take money back before a charge lands. At most an hour or a dollar of use is ever outstanding, and it is written off.

## The hourly record

`sealReceipts` commits one Merkle root per hour that has new receipts. It runs from the background jobs. `.github/workflows/hourly.yml` looks at `/api/v1/record` every hour so that this happens on a quiet site too.

## Releases

Contracts are never upgraded. A new version lands at an address known in advance (`RELEASE` in `src/lib/network.ts`, computed in `src/server/release.ts`), and the server deploys it with its own gas the first time it finds nothing there. The old ledger moves to the `rovix_v1` schema. `scripts/check-base.ts` rehearses a release against the real network without sending anything.

## Ledger

Double entry, in USDC base units. See the header of `src/server/ledger.ts` for the accounts. The database enforces three rules by itself:

1. Every entry sums to zero (deferred constraint trigger).
2. No account passes zero into the wrong sign (check constraint).
3. Entries and lines cannot be updated, deleted or truncated (triggers).

Credit fees are income when collected, not when promised.

## Sync and reconciliation

`src/server/sync.ts` reads events up to the confirmed head and applies each once. The cursor and the entries commit in one transaction. Reconciliation compares every balance with the contracts at that same block. A mismatch puts the account on hold.

## Real-money safeguards for the operator

Rovix pays the gas for account payments and credit collection, so both have floors.

- Account payments start at $0.05 (`ROVIX_MIN_PAYMENT`). An account can make 200 payments under $0.20 a day. Smaller or more frequent payments use credits.
- Credits are collected at $1, or at $0.05 after an hour or on request. When an owner takes credits back, everything owed is collected whatever its size.
- Payments are simulated first, so one that would fail costs nothing.

Log queries adapt to the provider. If the configured endpoint refuses a range, logs come from the public Base endpoint, and then in smaller ranges.

## Payment states

```
authorized -> submitted -> settled -> refunded
     |            |
     +------------+--> failed (reservation released)
accepted (credits) -> settled (collected), or refunded
```

A settlement transaction is signed and stored before it is sent, so a crash at any point can be picked up. A reservation is released only when the chain has refused the payment or its deadline has passed.

## Status

| Part | State |
|---|---|
| Accounts, agents, limits, deposits, withdrawals | Working |
| Account payments, credits, refunds, receipts, provider tools | Working |
| Ledger, reconciliation, revenue reporting | Working |
| API, SDK, MCP server, console, documentation | Working |
| Paying from 13 tokenized stocks | Working. Rehearsed on Base against every real pool and feed |
| Hourly seals and the public record | Working |
| AI models and `rovix/auto` | Built and tested against a stand-in. Opens with `ROVIX_MODELS_KEY` from Featherless (`lib/featherless.ts`), whose pay-as-you-go plan allows resale |
| Holder fee tiers | Tested. Needs a token and thresholds |
| Buyback and burn | Contract tested with a stand-in router. Needs a token and a market |
| Token and NVDAc liquidity manager | Planned. Its 20% share waits in `RovixRevenue` |
| ERC-8004 identities and daily statements (`identity.ts`), hosted MCP with OAuth (`mcp.ts`, `oauth.ts`), agents it can pay as (`hosted.ts`, whose keys are sealed with AES-256-GCM, and `web.ts`, which opens only public addresses), practice trading (`lib/trading.ts`, `trading.ts`) | Built |
| Earn (`RovixEarn.sol`, `earn.ts`): yield above the deposit pays for AI. `EARN.open` in `lib/network.ts` turns it on, and the server deploys it to its known address | Built |
| Trading with real money (`RovixTrade.sol`, `RovixDesk.sol`, `RovixMarkets.sol`, `desks.ts`): one contract per desk, limits checked on chain, the agent signs each trade. `TRADE.open` turns it on | Built |
| Staking, recurring charges, notifications | Planned |

## External facts and where they came from

| Fact | Source |
|---|---|
| USDC addresses on Base and Base Sepolia | Circle |
| NVDAc `0xb200...108C` | base.org/assets, docs for tokenized stocks on Base |
| Stock tokens and their price feeds | Coinbase's public API, `api.coinbase.com/v1/tokenized-stocks` and `/nav-feeds` |
| Stock pools | Aerodrome Slipstream factory `0x9CB220581b91b0C83223012FE69688b92aD07a76`, `getPool` for each token, deepest by USDC held, read on 27 December 2026 |
| ERC-8004 registries on Base | github.com/erc-8004/erc-8004-contracts. Not used yet |
| OpenRouter bans reselling API access | openrouter.ai/terms, section 7(4), read on 27 December 2026 |
| x402 v2 headers and the `exact` scheme | x402 Foundation specification |

Tickers are never used to identify an asset, because copies exist.
