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
| `RovixAccount` | One per customer. USDC, agents, limits, withdrawals | Customer USDC |
| `RovixReserve` | Credits, backed one for one | USDC behind credits |
| `RovixSettlement` | Submits batches, records receipt roots | No |
| `RovixRevenue` | Collected fees, deductions, 80/20 split | Fees |
| `RovixConverter` | Sells a listed stock token for USDC into an account | Only within a transaction |
| `RovixBuyback` | Buys and burns the token | Only the buyback share |

### Choices worth knowing

- **A purpose-built account, not a general smart wallet.** Limits here are a few numbers checked in one function, which is easier to review than a wallet with plugins. The owner can still be a smart wallet or multisig, because owner checks use `msg.sender` and sign-in supports ERC-1271 and ERC-6492.
- **Payments work without us.** Anyone can submit a signed payment at the standard fee.
- **Limits include the fee**, so the number an owner sets is the most they can lose.
- **Windows are fixed**: UTC days, and 30-day periods counted from 1 January 1970. Fixed windows cost less gas than rolling ones. Spending can bunch up around a boundary.
- **Batches skip failures, and refuse to run short of gas.** Otherwise gas estimation settles on an amount that makes a payment fail quietly.

## Two ways to pay

**Account.** The agent signs `Payment`. The server reserves, simulates, submits and waits for confirmation. The contract enforces every limit except service type and hold.

**Credits.** The agent signs a `Voucher`: a running total per payee. One claim pays any number of payments. Moving credits needs the agent's signature and the settlement contract together. The contract enforces only the total credits given to that agent. The server enforces the rest. Releasing credits takes 24 hours so providers can collect first.

What a provider relies on: until credits are collected, the provider trusts Rovix to submit the voucher. The amount at risk is what has built up since the last collection.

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
| NVDAc conversion | Contract tested with a stand-in router. Needs pool depth, an eligibility review and a console screen |
| ANTc conversion | As above, plus a confirmed route. The market found is on Aerodrome, and the adapter is for Uniswap v3 |
| Holder fee tiers | Tested. Needs a token and thresholds |
| Buyback and burn | Contract tested with a stand-in router. Needs a token and a market |
| Token and NVDAc liquidity manager | Planned. Its 20% share waits in `RovixRevenue` |
| Recurring charges, notifications, treasury automation, collateral, other networks | Planned |

## External facts and where they came from

| Fact | Source |
|---|---|
| USDC addresses on Base and Base Sepolia | Circle |
| NVDAc `0xb200...108C` | base.org/assets, docs for tokenized stocks on Base |
| ANTc `0xb200...Ba28` | Coinbase Wallet listing, base.org/markets |
| Uniswap SwapRouter02 on Base `0x2626664c2603336E57B271c5C0b26F421741e481` | Uniswap deployment docs. Pass it when deploying `RovixConverter` |
| x402 v2 headers and the `exact` scheme | x402 Foundation specification |

Tickers are never used to identify an asset, because copies exist.
