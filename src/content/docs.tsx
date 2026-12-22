import Link from 'next/link';
import type { ReactNode } from 'react';
import { Code } from '@/components/code';
import { STOCKS } from '@/lib/network';
import { SITE } from './site';

export interface Doc { slug: string; title: string; about: string; group: string; body: ReactNode }
const T = ({ head, rows }: { head: string[]; rows: ReactNode[][] }) => (
  <div className="scroll" tabIndex={0}><table className="rows"><thead><tr>{head.map((h) => <th key={h} scope="col">{h}</th>)}</tr></thead><tbody>{rows.map((r, i) => <tr key={i}>{r.map((c, j) => (j ? <td key={j}>{c}</td> : <th key={j} scope="row">{c}</th>))}</tr>)}</tbody></table></div>
);

export const DOCS: Doc[] = [
  { slug: 'getting-started', group: 'Start', title: 'Getting started', about: 'From nothing to an agent that pays for something.', body: <>
    <p>You need a wallet with USDC on Base and a few cents of ETH for gas. Start small while you try it out.</p>
    <h2>Set up the account</h2>
    <ol><li>Open the <Link href="/app">console</Link>, choose your wallet and sign in. It is free.</li><li>Choose <b>Open account</b> and confirm. Only your wallet controls it.</li><li>Choose <b>Add USDC</b>. It shows up after a few seconds.</li><li>Choose <b>Add an agent</b>, give it money and confirm. Then copy its setup.</li></ol>
    <h2 id="agent">Connect your agent</h2>
    <p>There are two ways, and either is fine.</p>
    <ul><li><b>Start from the console.</b> Add an agent, choose <b>Copy setup</b> and paste it where your agent runs. <b>Send a test payment</b> shows you it works.</li><li><b>Start from the agent.</b> Give it the setup below. The first time, it answers with a link. Open the link, check the code and approve it. There is no key to copy.</li></ul>
    <Code label="Setup for an AI app">{`{
  "mcpServers": {
    "rovix": { "command": "npx", "args": ["-y", "${SITE}/sdk/rovix-mcp.tgz"] }
  }
}`}</Code>
    <Code label="In your own code">{`import { connect } from '@rovix/sdk/node'

const agent = await connect({ name: 'Research agent' }) // gives you a link the first time

const payment = await agent.pay({ payee: '0x...', amount: 50_000n }) // $0.05
console.log(payment.status, payment.txHash)`}</Code>
    <h2 id="local">Run it all on your machine</h2>
    <p>This starts a local chain, deploys the contracts, creates pretend USDC and opens the site at port 3000. It needs Node 22 and nothing else.</p>
    <Code label="Local setup">{`git clone https://github.com/rovix-dev/rovix
cd rovix
npm install
npm run dev:local`}</Code></> },
  { slug: 'accounts', group: 'Start', title: 'Accounts', about: 'The contract that holds your USDC.', body: <>
    <p>A Rovix account is a contract on Base with one owner: your wallet. It is a small fixed proxy, so its rules cannot be upgraded after you open it.</p>
    <h2>What the money is doing</h2>
    <T head={['Balance', 'Meaning']} rows={[['Free', 'In your account and not given to an agent. Withdraw it whenever you like.'], ['With agents', 'What each agent can use. It stays in your account until it is spent.'], ['Credits', 'USDC you moved into the credit reserve.']]} />
    <h2>Changing the owner</h2><p>Ownership moves in two steps: you name the new wallet, and that wallet accepts. The old owner&rsquo;s sessions and API keys stop working at once.</p>
    <h2>If you lose the wallet</h2><p>Rovix cannot recover an account, because it has no power over it. Use a wallet with its own recovery, such as a smart wallet with a passkey backup or a multisig. Both can own an account.</p></> },
  { slug: 'agents', group: 'Start', title: 'Agents', about: 'Create, pause, replace and close agents.', body: <>
    <p>An agent is a key, a share of the account&rsquo;s money, and a set of limits. An account can have any number of them.</p>
    <T head={['Action', 'What happens']} rows={[['Pause', 'Rovix stops its payments immediately, with nothing to confirm. Good for the first ten seconds of a problem.'], ['Lock', 'The contract itself refuses the agent. Needs a transaction.'], ['New setup', 'Makes a new key. The old one stops working for account payments when the transaction confirms. Credits given to the old key have to be taken back separately.'], ['Move to another', 'Shift some of one agent\u2019s money to another.'], ['Close', 'Permanent. What is left of its share returns to your account.']]} />
    <p>If an agent&rsquo;s setup leaks, open the agent and choose <b>Pause</b>, then <b>New setup</b>. Someone holding the old key can submit payments straight to the contract, so only the on-chain step fully stops it. Until then your limits still apply.</p></> },
  { slug: 'funding', group: 'Start', title: 'Funding', about: 'Putting USDC in and taking it out.', body: <>
    <p>When you give an agent more than your account holds, the rest can come straight from your wallet. You can also send USDC on the right network to your account&rsquo;s address, from any wallet or exchange. A deposit counts once it is a few blocks deep, usually within ten seconds. Each transfer is counted once, however often the ledger syncs.</p>
    <p>Only send USDC. If another token arrives by mistake, the owner can recover it by calling <code>rescueToken</code> on the account contract.</p>
    <h2>Withdrawing</h2><p>Withdraw any free money to any address. Withdrawals go straight from your wallet to your contract, so they work even if Rovix is paused or offline.</p></> },
  { slug: 'spending-controls', group: 'Control', title: 'Spending controls', about: 'Every limit, and what enforces it.', body: <>
    <T head={['Limit', 'Kept by the contract', 'Kept by Rovix']} rows={[['Money given to it', 'Yes', 'Yes'], ['One payment', 'Yes', 'Yes'], ['One day (resets at 00:00 UTC)', 'Yes', 'Yes'], ['30 days (fixed periods)', 'Yes', 'Yes'], ['Approved payees', 'Yes', 'Yes'], ['Type of service', 'No', 'Yes'], ['Pause', 'No', 'Yes'], ['Lock, or stop all agents', 'Yes', 'Yes']]} />
    <p>The money you give an agent is its real ceiling. A new agent also starts at $100 a payment, $500 a day and $5,000 in 30 days, so one mistake cannot take everything at once. Change these when you add it, or on its page.</p>
    <p>Limits include the fee. An agent with a $10 limit can never cost you more than $10 in one payment.</p>
    <h2>Credits are different</h2><p>Credit payments do not touch the chain one by one, so the contract cannot check a daily limit on them. For credits, Rovix enforces every limit, and the contract enforces one: the total credits you gave that agent. Give an agent only as many as you could stand to lose.</p>
    <h2>Budgets and refusals</h2><p>A refused payment moves nothing and does not count towards a budget. The agent gets a code such as <code>over_daily_budget</code> and a sentence explaining it.</p></> },
  { slug: 'payments', group: 'Pay', title: 'How a payment runs', about: 'From the agent\u2019s signature to a settled transfer.', body: <>
    <ol><li>The agent asks for a quote and gets the price, the fee and whether its limits allow it.</li><li>It signs the exact payment: payee, amount, highest fee, a one-time number and a deadline.</li><li>Rovix runs its checks with the agent locked, so two payments cannot spend the same money.</li><li>The total is held in the ledger.</li><li>Rovix submits the signed payment. The contract checks everything again and transfers the USDC.</li><li>The ledger records it once the block is confirmed, and a receipt is issued.</li></ol>
    <h2>States</h2><T head={['State', 'Meaning']} rows={[[<code key="1">authorized</code>, 'Checked and held. Not sent yet.'], [<code key="2">submitted</code>, 'Sent to Base, waiting for confirmation.'], [<code key="3">settled</code>, 'Paid. For credits, the provider has collected it.'], [<code key="4">accepted</code>, 'Paid in credits. Final for the agent, waiting for the provider to collect.'], [<code key="5">failed</code>, 'Not paid. The held money went back to the agent.'], [<code key="6">refunded</code>, 'Returned in full by the provider.']]} />
    <h2>Retrying safely</h2><p>Send the same <code>idempotencyKey</code> and you get the first payment back instead of a second one. If a call times out, retry with the same key.</p>
    <h2>Smallest payment</h2><p>Payments from the account start at $0.05, because each one is its own transaction and Rovix pays the gas. An account can make 200 payments under $0.20 a day. For anything smaller or more frequent, use <Link href="/docs/credits">credits</Link>, which go down to $0.000001.</p>
    <h2>Fees</h2><p>Up to 1.5% of the amount, on top of it. The contract refuses anything higher, and the agent signs the highest fee it will accept.</p></> },
  { slug: 'sdk', group: 'Pay', title: 'SDK', about: 'For agents written in TypeScript or JavaScript.', body: <>
    <Code label="Install">{`npm install ${SITE}/sdk/rovix-sdk.tgz`}</Code><p>The package is served from this site until it is published to npm. It runs on Node 20 or later, Bun, Deno and edge runtimes.</p>
    <h2>Connecting</h2><p><code>connect()</code> from <code>@rovix/sdk/node</code> makes the agent&rsquo;s own key the first time, prints a link for you to approve, and connects by itself from then on. Where nothing can be saved, such as serverless functions, use <code>Rovix.fromEnv()</code> with the setup from the console.</p>
    <h2>Methods</h2><T head={['Call', 'Does']} rows={[[<code key="1">agent.fetch(url, init, options)</code>, 'Like fetch, and pays when asked to.'], [<code key="2">agent.pay(target, options)</code>, 'Pays a request ID or an address.'], [<code key="3">agent.quote(target)</code>, 'Price, fee, and whether it is allowed.'], [<code key="4">agent.status()</code>, 'Money, limits and what is left.'], [<code key="5">agent.payments()</code>, 'Its last 100 payments.'], [<code key="6">verifyReceipt(receipt, signer)</code>, 'Checks a receipt without calling Rovix.']]} />
    <h2>Options for pay and fetch</h2><T head={['Option', 'Meaning']} rows={[[<code key="1">maxTotal</code>, 'Refuse if the total with the fee is higher. In USDC base units.'], [<code key="2">rail</code>, '"account", "credits", or "auto" (the default), which uses credits when the service takes them and the agent has enough.'], [<code key="3">idempotencyKey</code>, 'For pay only. Makes a retry safe.'], [<code key="4">allowExact</code>, 'For fetch only. Lets the agent pay standard x402 services from its own key.']]} />
    <h2>Errors</h2><Code label="Handling errors">{`import { RovixError } from '@rovix/sdk'

try {
  await agent.pay({ requestId }, { maxTotal: 100_000n })
} catch (e) {
  if (e instanceof RovixError) console.log(e.code, e.message)
}`}</Code></> },
  { slug: 'http-402', group: 'Pay', title: 'HTTP 402', about: 'How Rovix works with the x402 standard.', body: <>
    <p>A paid service answers <code>402 Payment Required</code> with a <code>PAYMENT-REQUIRED</code> header. The agent pays and repeats the request with a <code>PAYMENT-SIGNATURE</code> header. The service answers with a <code>PAYMENT-RESPONSE</code> header. These are the header names from version 2 of <a href="https://github.com/x402-foundation/x402">x402</a>.</p>
    <h2>Services that use Rovix</h2><p>They offer a payment scheme called <code>rovix</code>, carrying a payment request ID. The agent sends back a receipt, which Rovix lets the service accept once. This scheme is ours. It is not part of the x402 standard.</p>
    <h2>Services that do not</h2><p>Most x402 services use the <code>exact</code> scheme, which needs a signature from a plain wallet holding USDC. With <code>allowExact</code>, the agent draws what it needs from the account to its own address, under all its limits, and signs from there. Draws are at least $0.05. What is left over pays for the next one.</p>
    <p>Two things to know. The contract sees a payment to the agent itself, so approved-payee rules cannot see the final service. If you limit payees, the agent&rsquo;s own address has to be on the list for this to work. And if the service fails after the draw, the money stays at the agent&rsquo;s address.</p></> },
  { slug: 'mcp', group: 'Pay', title: 'MCP server', about: 'Give any MCP client a budget.', body: <>
    <Code label="MCP settings">{`{
  "mcpServers": {
    "rovix": { "command": "npx", "args": ["-y", "${SITE}/sdk/rovix-mcp.tgz"] }
  }
}`}</Code>
    <p>Ask your agent to connect to Rovix. It gives you a link and a short code. Open the link, check the code and approve. It made its own key, which stays in a private file on that machine, so there is nothing to copy.</p>
    <p>For several agents on one machine, give each its own name with <code>ROVIX_AGENT_NAME</code>. If you added the agent in the console instead, paste the setup it gave you.</p>
    <T head={['Tool', 'Does']} rows={[[<code key="0">rovix_connect</code>, 'Gives you the link to approve, or says it is connected.'], [<code key="1">rovix_budget</code>, 'Money, limits and what is left.'], [<code key="2">rovix_pay_request</code>, 'Pays a payment request, up to a maximum the agent has to state.'], [<code key="3">rovix_pay_address</code>, 'Sends USDC to an address.'], [<code key="4">rovix_fetch</code>, 'Calls a paid service, up to a stated maximum.'], [<code key="5">rovix_payments</code>, 'Recent payments.']]} />
    <p>It runs on your machine and keeps the key there. A model can be talked into a bad purchase by something it reads, so set tight limits and approve payees where you can.</p></> },
  { slug: 'providers', group: 'Sell', title: 'Selling to agents', about: 'Charge per call without building billing.', body: <>
    <ol><li>In the console, open <b>Selling</b> and add your name and the address that should be paid.</li><li>Add a service with a fixed price, or a price per unit for metered use.</li><li>On the same page, create a key for your server.</li><li>Wrap your handler.</li></ol>
    <Code label="Metered service">{`const rovix = new RovixProvider({ apiKey, serviceId, apiUrl: '${SITE}' })

export const POST = rovix.protect(
  async (req, receipt) => Response.json(await run(req)),
  (req) => ({ quantity: Number(new URL(req.url).searchParams.get('tokens')) }),
)`}</Code><p>For Express, use <code>app.get(path, rovix.express(), handler)</code>. The receipt is on <code>req.rovix</code>.</p>
    <h2>Getting paid</h2><p>Account payments arrive in your wallet when they settle. Credit payments add up, and Rovix collects them for you when a customer owes you $1, or $0.05 after an hour. This happens when the background job runs, which is every ten minutes or so on a busy site. You can also choose <b>Collect now</b> for anything from $0.05.</p>
    <p>Until you collect, you are relying on Rovix to submit the agent&rsquo;s signed total. If you would rather not, turn credits off for the service.</p>
    <h2>Refunds</h2><p>A credit payment you have not collected can be refunded with one call. For an account payment, send the USDC back to the customer&rsquo;s account from your payout address and submit the transaction hash. Rovix confirms it.</p>
    <h2>Not available yet</h2><p>Subscriptions and other recurring charges.</p></> },
  { slug: 'receipts', group: 'Sell', title: 'Receipts', about: 'Proof of payment that anyone can check.', body: <>
    <p>A receipt names the account, agent, payee, amount, fee and transaction, and is signed by Rovix. Share its page, or check it yourself.</p>
    <Code label="Check a receipt">{`import { verifyReceipt } from '@rovix/sdk'

// Get the trusted signer once, from /api/v1/health, and keep it.
const ok = await verifyReceipt(receipt, receiptSigner)`}</Code>
    <p>Batches of receipts are anchored on Base as a Merkle root, which can be added but never changed. <code>GET /receipts/:id</code> returns the proof, and <code>verifyReceipt</code> on the settlement contract checks it.</p>
    <p>A receipt proves payment. To stop one receipt buying two deliveries, services also mark it as used, which the provider SDK does for you.</p></> },
  { slug: 'credits', group: 'Money', title: 'Credits', about: 'For payments too small to settle one by one.', body: <>
    <p>One credit is one US dollar of spending. The reserve contract holds one USDC for each. Credits do not expire, and they are not a token: you cannot trade or send them outside Rovix.</p>
    <h2>How one transaction covers a thousand payments</h2><p>With each payment, the agent signs a new running total for that provider. Only the latest total matters, so the provider collects everything with one transfer.</p>
    <p>Collecting needs two things: the agent&rsquo;s signature and the settlement contract. Rovix cannot move credits an agent did not sign for, and an agent&rsquo;s key alone cannot either.</p>
    <h2>Getting them back</h2><T head={['Credits redeemed', 'Fee (2%)', 'USDC you get']} rows={[['$100.00', '$2.00', '$98.00']]} />
    <p>Credits you gave to an agent take 24 hours to come back, so providers can collect what they have already earned. After that, redeem them at once.</p></> },
  { slug: 'tokenized-assets', group: 'Money', title: 'Tokenized stocks', about: 'Funding an account by selling stock tokens.', body: <>
    <p>The conversion contract is written and tested. It is not switched on yet.</p>
    <T head={['Token', 'Address on Base']} rows={STOCKS.map((s) => [s.symbol, <code key="a">{s.address}</code>])} />
    <p>Coinbase issues both. Copies with the same ticker exist on Base, so Rovix only ever matches the address.</p>
    <h2>What we found when we checked</h2><ul><li>Coinbase offers them to eligible people in eligible places outside the United States.</li><li>Transfers go through issuer policies that can refuse an address, so a transfer can fail. A failed conversion moves nothing.</li><li>They trade around the clock, but the price can drift from the stock when the exchange is closed, and there may be little to trade against.</li><li>ANTc&rsquo;s main market we found is on Aerodrome. Our adapter uses Uniswap v3, so ANTc needs either a Uniswap pool with real depth or a second adapter.</li></ul>
    <h2>Borrowing against them</h2><p>Using stocks as collateral is not offered and is not simulated anywhere on this site. It needs a real lender, price feeds, liquidation and a legal review.</p></> },
  { slug: 'api', group: 'Reference', title: 'API reference', about: 'Every endpoint at /api/v1.', body: <>
    <p>Amounts are text in USDC base units: <code>&quot;1000000&quot;</code> is one dollar. Times are ISO 8601. Errors look like this:</p>
    <Code label="Error">{`{ "error": { "code": "over_daily_budget", "message": "This would go over the agent's daily budget.", "check": "daily" } }`}</Code>
    <h2>Signing in</h2><T head={['Who', 'How']} rows={[['Owner', 'A wallet signature starts a browser session.'], ['Your server', <><code>Authorization: Bearer rvx_...</code> with the read or provider permission.</>], ['Agent', 'Signs each request with its own key. The SDK does this.']]} />
    <h2>Agents</h2><T head={['Endpoint', 'Does']} rows={[[<code key="1">GET /agent</code>, 'Its own money and limits'], [<code key="2">POST /quotes</code>, 'Price, fee and permission'], [<code key="3">POST /payments</code>, 'Pay. Waits for the result unless wait is false'], [<code key="4">GET /agent/payments</code>, 'Its payments'], [<code key="5">GET /agent/payments/:id</code>, 'One payment'], [<code key="6">GET /agent/link</code>, 'Whose agent this key is, once approved']]} />
    <h2>Owners (read permission)</h2><T head={['Endpoint', 'Does']} rows={[[<code key="1">GET /account</code>, 'Balances, totals and agents'], [<code key="2">GET /agents, /agents/:id</code>, 'Agents with limits and use'], [<code key="3">GET /payments</code>, 'Filter by agent, status, before, limit'], [<code key="4">GET /payments/export</code>, 'CSV'], [<code key="5">GET /account/money</code>, 'Deposits, withdrawals, credits'], [<code key="6">GET /account/ledger</code>, 'Double entries'], [<code key="7">GET /account/reconciliation</code>, 'Last comparison with the chain']]} />
    <p>Changing a name or service types, and pausing, need the owner&rsquo;s session: <code>PATCH /agents/:id</code>. Everything that moves money or changes a limit is a transaction from the owner&rsquo;s wallet, so there is no endpoint for it.</p>
    <h2>Providers (provider permission)</h2><T head={['Endpoint', 'Does']} rows={[[<code key="1">GET /provider</code>, 'Services, earnings and payments'], [<code key="2">POST /provider/services</code>, 'Add a service'], [<code key="3">PUT /provider/services/:id</code>, 'Change a service'], [<code key="4">POST /payment-requests</code>, 'Ask for a payment'], [<code key="5">POST /receipts/:id/consume</code>, 'Accept a receipt, once'], [<code key="6">POST /refunds</code>, 'Refund a payment'], [<code key="7">POST /provider/collect</code>, 'Collect credits now']]} />
    <h2>Public</h2><T head={['Endpoint', 'Does']} rows={[[<code key="1">GET /health</code>, 'Network, contracts and status'], [<code key="2">GET /services</code>, 'Services open to agents'], [<code key="3">GET /payment-requests/:id</code>, 'What a request asks for'], [<code key="4">GET /receipts/:id</code>, 'A receipt and its proof'], [<code key="5">GET /transparency</code>, 'Revenue and reserves']]} />
    <h2>Limits</h2><p>1,200 requests a minute per agent and 3,000 per IP address. Over that you get <code>429</code> with a <code>Retry-After</code> header.</p></> },
  { slug: 'security', group: 'Reference', title: 'Security', about: 'Who holds what power, and what could go wrong.', body: <>
    <p>Rovix is built so that no single key, ours included, can take a customer&rsquo;s money. The contracts and the ledger are tested together on every change, including with random sequences of actions that check the money still adds up. Software can still fail, so keep in an account only what your agents need.</p>
    <h2>Roles</h2><T head={['Role', 'Can', 'Cannot']} rows={[['Owner', 'Everything on their account', 'Touch anyone else\u2019s'], ['Agent key', 'Sign payments within its limits', 'Change limits, withdraw, or see other agents\u2019 money'], ['Operator (our server)', 'Submit signed payments, charge up to 1.5%, collect signed credit totals', 'Create a payment, change a limit, withdraw'], ['Protocol admin', 'Name operators, lower the fee, pause payments, record costs against fees', 'Move or freeze customer money, block withdrawals, raise the fee past 1.5%']]} />
    <h2>If our server were taken over</h2><p>An attacker could refuse or delay payments, show wrong figures, and charge up to the 1.5% fee the agent signed. They could not take account balances. For credits, moving money still needs a signature from the agent&rsquo;s key.</p>
    <h2>If an agent&rsquo;s key leaked</h2><p>The thief could spend that agent&rsquo;s share, up to its limits, until you lock it or make a new setup. Approved payees make this far less useful to them. See <Link href="/docs/agents">Agents</Link>.</p>
    <h2>Keeping the books honest</h2><ul><li>Entries that do not balance are refused by the database itself, as are edits and deletions.</li><li>No balance can go below zero, even by a coding mistake.</li><li>Every account is compared with the chain at the same block. A mismatch stops its payments.</li></ul>
    <h2>Reporting a problem</h2><p>Use <a href="https://github.com/rovix-dev/rovix/security">private reporting on GitHub</a>. Please do not open a public issue for something exploitable.</p></> },
  { slug: 'status', group: 'Reference', title: 'What works today', about: 'Built, waiting and planned.', body: <>
    <h2>Working</h2><ul><li>Accounts, agents, limits, deposits and withdrawals</li><li>Account payments, credit payments, refunds and receipts</li><li>Ledger, reconciliation and revenue reporting</li><li>Provider services, metered pricing and HTTP 402</li><li>API, SDK, MCP server and console</li></ul>
    <h2>Built and tested, waiting for something outside</h2><T head={['Part', 'Needs']} rows={[['NVDAc conversion', 'A pool with enough depth, an eligibility review and a console screen'], ['ANTc conversion', 'The same, plus a confirmed trading route'], ['Fee discounts', '$TOKEN to exist, and the holding levels'], ['Buy and burn', '$TOKEN and a market for it']]} />
    <h2>Planned, not built</h2><ul><li>The contract that manages the $TOKEN and NVDAc pool</li><li>Recurring charges</li><li>Email or push notifications</li><li>Automatic budget changes and treasury rules across many agents</li><li>Paying providers directly in tokenized stocks</li><li>Borrowing against stocks</li><li>Networks other than Base</li></ul></> },
];
