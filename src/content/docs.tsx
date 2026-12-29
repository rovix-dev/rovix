import Link from 'next/link';
import type { ReactNode } from 'react';
import { Code } from '@/components/code';
import { STOCKS } from '@/lib/network';
import { EARN_ON, MODELS_ON } from './live';
import { MARKETS } from '@/lib/trading';
import { EARN, TRADE } from '@/lib/network';
import { ROVIX, STANDARD, TIERS, aiFee } from '@/lib/token';
import { SITE, packed } from './site';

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
    "rovix": { "command": "npx", "args": ["-y", "${SITE}${packed('mcp')}"] }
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
    <T head={['Action', 'What happens']} rows={[['Pause', 'Rovix stops its payments immediately, with nothing to confirm. Good for the first ten seconds of a problem.'], ['Lock', 'The contract itself refuses the agent. Needs a transaction.'], ['New setup', 'Makes a new key. The old one stops working for account payments when the transaction confirms, and so does its key for AI models. Credits given to the old key have to be taken back separately.'], ['Move to another', 'Shift some of one agent\u2019s money to another.'], ['Close', 'Permanent. What is left of its share returns to your account.']]} />
    <p>If an agent&rsquo;s setup leaks, open the agent and choose <b>Pause</b>, then <b>New setup</b>. Someone holding the old key can submit payments straight to the contract, so only the on-chain step fully stops it. Until then your limits still apply.</p></> },
  { slug: 'funding', group: 'Start', title: 'Funding', about: 'Putting USDC in and taking it out.', body: <>
    <p>When you give an agent more than your account holds, the rest can come straight from your wallet. You can also send USDC on the right network to your account&rsquo;s address, from any wallet or exchange. A deposit counts once it is a few blocks deep, usually within ten seconds. Each transfer is counted once, however often the ledger syncs.</p>
    <p>Send USDC, or a <Link href="/docs/stocks">stock Rovix can pay with</Link>. If another token arrives by mistake, the owner can take it out by calling <code>withdrawToken</code> on the account contract.</p>
    <h2>Withdrawing</h2><p>Withdraw any free money to any address. Withdrawals go straight from your wallet to your contract, so they work even if Rovix is paused or offline.</p></> },
  { slug: 'spending-controls', group: 'Control', title: 'Spending controls', about: 'Every limit, and what enforces it.', body: <>
    <T head={['Limit', 'Kept by the contract', 'Kept by Rovix']} rows={[['Money given to it', 'Yes', 'Yes'], ['One payment', 'Yes', 'Yes'], ['One day (resets at 00:00 UTC)', 'Yes', 'Yes'], ['30 days (fixed periods)', 'Yes', 'Yes'], ['Approved payees', 'Yes', 'Yes'], ['Shares of a stock it can sell', 'Yes', 'Yes'], ['AI models, one day', 'Yes', 'Yes'], ['Type of service', 'No', 'Yes'], ['Pause', 'No', 'Yes'], ['Lock, or stop all agents', 'Yes', 'Yes']]} />
    <p>The money you give an agent is its real ceiling. A new agent also starts with limits that follow that money: about half of it in one payment, all of it in a day, and ten times it in 30 days. They start no lower than $5, $20 and $200, and no higher than $100, $500 and $5,000. AI starts between $5 and $20 a day. Change any of them when you add it, or on its page.</p>
    <p>Limits include the fee. An agent with a $10 limit can never cost you more than $10 in one payment.</p>
    <h2>Credits are different</h2><p>Credit payments do not touch the chain one by one, so the contract cannot check a daily limit on them. For credits, Rovix enforces every limit, and the contract enforces one: the total credits you gave that agent. Give an agent only as many as you could stand to lose.</p>
    <h2>Budgets and refusals</h2><p>A refused payment moves nothing and does not count towards a budget. The agent gets a code such as <code>over_daily_budget</code> and a sentence explaining it.</p></> },
  { slug: 'models', group: 'Pay', title: 'AI models', about: 'One key for over 100 open models, paid from the same balance.', body: <>
    {!MODELS_ON && <p><b>Not open yet.</b> Everything here is built and tested. It opens once our model provider is connected.</p>}
    <p>Each agent can have a key that works in any tool made for OpenAI. The key spends that agent&rsquo;s money, inside its limits, and can do nothing else.</p>
    <Code label="Setup">{`OPENAI_BASE_URL=${SITE}/v1
OPENAI_API_KEY=rvx_ai_...`}</Code>
    <Code label="From a terminal">{`curl ${SITE}/v1/chat/completions \\
  -H "Authorization: Bearer $OPENAI_API_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{"model": "rovix/auto", "messages": [{"role": "user", "content": "Hello"}]}'`}</Code>
    <h2>Short answers</h2><p>Many models think before they answer, and thinking uses tokens too. When there is room for fewer than 1,000 tokens, Rovix asks the model to skip the thinking, unless you set <code>reasoning_effort</code> or <code>chat_template_kwargs</code> yourself. Some models cannot skip it. If an answer still comes back empty and cost under a tenth of a cent, it is free, up to 20 times a day for each account, and <code>rovix.note</code> in the reply says what happened.</p>
    <h2>Getting a key</h2><p>In the console, open the agent and choose <b>Make its key</b>. An agent that has its own signing key can make one itself with <code>agent.aiKey()</code>. A new key stops the old one.</p>
    <h2>rovix/auto</h2><p>It works out how hard a request is and what it needs, such as tools, images or a long memory. Then it takes the cheapest model that can do it and scores well enough on independent benchmarks. The answer says which model was used. To choose yourself, use any name from <code>/v1/models</code>. If a model is busy, <code>rovix/auto</code> tries the next one.</p>
    <h2>Which models</h2><p>Open models from the labs that made them, such as Kimi, DeepSeek, GLM, Qwen, Muse Glimmer, Gemma and gpt-oss. GPT, Claude and Gemini are not here: their makers do not let services like ours pass on access.</p>
    <h2>What it costs</h2><p>The model&rsquo;s own price plus 8%. <code>/v1/models</code> lists prices with that included. The most a call could cost is held first, and the rest goes back as soon as it ends. A call that fails is free.</p>
    <h2>How it is charged</h2><p>Calls are too small to settle one at a time, so they add up. Once an agent has used $1, or after an hour, one charge covers them all. A new account is charged sooner, because what it may owe at once starts at $0.25 and grows as it pays. Up to eight calls can run at the same time for one account, and fewer when it is very busy. The contract sends it only to Rovix&rsquo;s revenue contract, only for agents you allow, and counts it against the same limits as everything else and a daily AI limit of its own.</p>
    <h2>What we keep</h2><p>The model, the number of tokens, the price and the time. Never what was asked or answered. Requests go to <a href="https://featherless.ai">Featherless</a>, which runs the models and has its own policy.</p></> },
  { slug: 'payments', group: 'Pay', title: 'How a payment runs', about: 'From the agent\u2019s signature to a settled transfer.', body: <>
    <ol><li>The agent asks for a quote and gets the price, the fee and whether its limits allow it.</li><li>It signs the exact payment: payee, amount, highest fee, a one-time number and a deadline.</li><li>Rovix runs its checks with the agent locked, so two payments cannot spend the same money.</li><li>The total is held in the ledger.</li><li>Rovix submits the signed payment. The contract checks everything again and transfers the USDC.</li><li>The ledger records it once the block is confirmed, and a receipt is issued.</li></ol>
    <h2>States</h2><T head={['State', 'Meaning']} rows={[[<code key="1">authorized</code>, 'Checked and held. Not sent yet.'], [<code key="2">submitted</code>, 'Sent to Base, waiting for confirmation.'], [<code key="3">settled</code>, 'Paid. For credits, the provider has collected it.'], [<code key="4">accepted</code>, 'Paid in credits. Final for the agent, waiting for the provider to collect.'], [<code key="5">failed</code>, 'Not paid. The held money went back to the agent.'], [<code key="6">refunded</code>, 'Returned in full by the provider.']]} />
    <h2>Retrying safely</h2><p>Send the same <code>idempotencyKey</code> and you get the first payment back instead of a second one. If a call times out, retry with the same key.</p>
    <h2>Smallest payment</h2><p>Payments from the account start at $0.05, because each one is its own transaction and Rovix pays the gas. An account can make 200 payments under $0.20 a day. For anything smaller or more frequent, use <Link href="/docs/credits">credits</Link>, which go down to $0.000001.</p>
    <h2>Fees</h2><p>Up to 1.5% of the amount, on top of it. The contract refuses anything higher, and the agent signs the highest fee it will accept.</p>
    <h2>Paying less with $ROVIX</h2><T head={['Hold', 'Payment fee', 'Fee on AI models']} rows={TIERS.map((t) => [t.tokens.toLocaleString('en-US'), `${(t.bps / 100).toFixed(2)}%`, `${(aiFee(STANDARD.aiBps, t.bps) / 100).toFixed(2)}%`])} />
    <p>Hold it in the wallet that owns your account. We look every hour and count your lowest balance over the last 24 hours, so a lower fee starts a day after you first hold enough, and ends soon after you do not. Settings shows where you are. Levels can change, and the new ones will be on the <Link href="/token">token page</Link>.</p></> },
  { slug: 'sdk', group: 'Pay', title: 'SDK', about: 'For agents written in TypeScript or JavaScript.', body: <>
    <Code label="Install">{`npm install ${SITE}${packed('sdk')}`}</Code><p>The package comes from this site, and only from here. Anything called Rovix on npm is not ours. It runs on Node 20 or later, Bun, Deno and edge runtimes.</p>
    <h2>Connecting</h2><p><code>connect()</code> from <code>@rovix/sdk/node</code> makes the agent&rsquo;s own key the first time, prints a link for you to approve, and connects by itself from then on. Where nothing can be saved, such as serverless functions, use <code>Rovix.fromEnv()</code> with the setup from the console.</p>
    <h2>Methods</h2><T head={['Call', 'Does']} rows={[[<code key="1">agent.fetch(url, init, options)</code>, 'Like fetch, and pays when asked to.'], [<code key="2">agent.pay(target, options)</code>, 'Pays a request ID or an address.'], [<code key="3">agent.quote(target)</code>, 'Price, fee, and whether it is allowed.'], [<code key="4">agent.status()</code>, 'Money, limits and what is left.'], [<code key="5">agent.payments()</code>, 'Its last 100 payments.'], [<code key="5b">agent.aiKey()</code>, 'A new key for AI models.'], [<code key="5c">agent.trade(order), agent.desk()</code>, 'Trade on its desk, and see it.'], [<code key="6">verifyReceipt(receipt, signer)</code>, 'Checks a receipt without calling Rovix.']]} />
    <h2>Options for pay and fetch</h2><T head={['Option', 'Meaning']} rows={[[<code key="1">maxTotal</code>, 'Refuse if the total with the fee is higher. In USDC base units.'], [<code key="2">rail</code>, '"account", "credits", "stock", or "auto" (the default). Auto uses credits where the service takes them, then USDC, then a stock you allow.'], [<code key="2b">stock</code>, 'Pay from this stock, such as "NVDAc".'], [<code key="3">idempotencyKey</code>, 'For pay only. Makes a retry safe.'], [<code key="4">allowExact</code>, 'For fetch only. Lets the agent pay standard x402 services from its own key.']]} />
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
  { slug: 'mcp', group: 'Pay', title: 'MCP servers', about: 'Your account inside Claude, and a budget for any agent.', body: <>
    <p>There are two. One lets <b>you</b> watch your account from Claude or ChatGPT. The other lets <b>an agent</b> pay.</p>
    <h2 id="hosted">For you, with nothing to install</h2>
    <Code label="Connector address">{`${SITE}/mcp`}</Code>
    <p>In Claude or ChatGPT, add a custom connector with this address. It sends you to Rovix to say yes. Then ask how your agents are doing. Your app may need a paid plan for this.</p>
    <T head={['Tool', 'Does']} rows={[[<code key="0">wallet_dashboard</code>, 'Money, agents, limits and the latest activity.'], [<code key="1">activity</code>, 'Payments and AI calls, for all agents or one.'], [<code key="2">pause_agent</code>, 'Stops an agent at once. Only you can resume it, in the console.']]} />
    <p>It has no tool that pays, withdraws or raises a limit, and its sign-in does not work anywhere else. Disconnect it under <Link href="/app/settings">Settings</Link>.</p>
    <h2 id="local">For an agent that pays</h2>
    <Code label="MCP settings">{`{
  "mcpServers": {
    "rovix": { "command": "npx", "args": ["-y", "${SITE}${packed('mcp')}"] }
  }
}`}</Code>
    <p>Ask your agent to connect to Rovix. It gives you a link and a short code. Open the link, check the code and approve. It made its own key, which stays in a private file on that machine, so there is nothing to copy.</p>
    <p>For several agents on one machine, give each its own name with <code>ROVIX_AGENT_NAME</code>. If you added the agent in the console instead, paste the setup it gave you.</p>
    <T head={['Tool', 'Does']} rows={[[<code key="0">rovix_connect</code>, 'Gives you the link to approve, or says it is connected.'], [<code key="1">rovix_budget</code>, 'Money, limits and what is left.'], [<code key="2">rovix_pay_request</code>, 'Pays a payment request, up to a maximum the agent has to state.'], [<code key="3">rovix_pay_address</code>, 'Sends USDC to an address.'], [<code key="4">rovix_fetch</code>, 'Calls a paid service, up to a stated maximum.'], [<code key="5">rovix_payments</code>, 'Recent payments.'], [<code key="6">rovix_desk, rovix_trade</code>, 'Its desk, and a trade on it. The answer says if the money is real.']]} />
    <p>It runs on your machine and keeps the key there. A model can be talked into a bad purchase by something it reads, so set tight limits and approve payees where you can.</p></> },
  { slug: 'providers', group: 'Sell', title: 'Selling to agents', about: 'Charge per call without building billing.', body: <>
    <ol><li>In the console, open <b>Settings</b>, then <b>Selling</b>, and add your name and the address that should be paid.</li><li>Add a service with a fixed price, or a price per unit for metered use.</li><li>On the same page, create a key for your server.</li><li>Wrap your handler.</li></ol>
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
    <p>Receipts are sealed on Base every hour as a Merkle root, which can be added but never changed. <code>GET /receipts/:id</code> returns the proof, and <code>verifyReceipt</code> on the settlement contract checks it.</p>
    <p>A receipt proves payment. To stop one receipt buying two deliveries, services also mark it as used, which the provider SDK does for you.</p></> },
  { slug: 'record', group: 'Sell', title: 'The record', about: 'How receipts are sealed on Base every hour.', body: <>
    <p>Every AI call and payment gets a receipt. In each hour with new receipts, Rovix hashes them together and writes one fingerprint to Base. The <Link href="/analytics">record page</Link> shows each seal and its transaction.</p>
    <h2>What a seal proves</h2><p>That a receipt existed by then and has not changed since. The settlement contract can add a seal but never edit or remove one. Each receipt carries its own proof, checked in your browser when you open it.</p>
    <h2>What it does not prove</h2><p>A receipt for an AI call holds a fingerprint of the model and token counts that Rovix reports. It shows we have not changed our story. It cannot show from outside that the count was right.</p>
    <h2>Who can see what</h2><p>The page shows amounts and models, never whose they are. A receipt names the account and agent, and only someone with its link can open it.</p>
    <h2 id="statement-v1">Public agents</h2>
    <p>Agents are private. You can make one public from its page, under <b>Lock, rename or close</b>. Your wallet registers it in <a href="https://eips.ethereum.org/EIPS/eip-8004">ERC-8004</a>, the shared list of agents on Base, so the name is yours and not ours.</p>
    <p>After each day it was used, Rovix posts a statement beside it: how many calls and payments, and how much was spent. It never says who was paid, but your wallet owns the name, and anyone can follow a wallet to its payments on Base. The registry does not let an owner vouch for their own agent, so the statement comes from our server&rsquo;s wallet, with a hash of the full text. The score it carries is only the number of receipts that day, not a rating.</p>
    <p>What is on Base stays there. You can stop using the agent, but not erase its past.</p></> },
  { slug: 'credits', group: 'Money', title: 'Credits', about: 'For payments too small to settle one by one.', body: <>
    <p>One credit is one US dollar of spending. The reserve contract holds one USDC for each. Credits do not expire, and they are not a token: you cannot trade or send them outside Rovix.</p>
    <h2>How one transaction covers a thousand payments</h2><p>With each payment, the agent signs a new running total for that provider. Only the latest total matters, so the provider collects everything with one transfer.</p>
    <p>Collecting needs two things: the agent&rsquo;s signature and the settlement contract. Rovix cannot move credits an agent did not sign for, and an agent&rsquo;s key alone cannot either.</p>
    <h2>Getting them back</h2><T head={['Credits redeemed', 'Fee (2%)', 'USDC you get']} rows={[['$100.00', '$2.00', '$98.00']]} />
    <p>Credits you gave to an agent take 24 hours to come back, so providers can collect what they have already earned. After that, redeem them at once.</p></> },
  { slug: 'stocks', group: 'Money', title: 'Paying from stocks', about: 'Settle a USDC bill from a tokenized stock you hold.', body: <>
    <p>Keep a stock in your Rovix account and let an agent pay bills from it. The seller always gets USDC. Just enough of the stock is sold, in the same transaction as the payment, and you keep the rest.</p>
    <h2>Setting it up</h2><ol><li>Send one of the tokens below to your account&rsquo;s address on Base.</li><li>Open an agent in the console and choose <b>Stocks</b>. Set how many shares it may sell.</li><li>That is all. The agent uses its USDC first, and the stock only when that runs short. In code, <code>{"pay(target, { stock: 'NVDAc' })"}</code> uses the stock straight away.</li></ol>
    <h2>What protects you</h2><ul><li>Every limit applies as it does to any payment: per payment, per day, per 30 days and approved payees.</li><li>An agent can never sell more shares than you allowed, or more than it signed for.</li><li>The sale has to be within 3% of the stock&rsquo;s Chainlink price. You can change that on the account contract, up to 10%. If the price is more than four days old, nothing is sold.</li><li>The list of stocks, pools and price feeds is fixed in the contract. Nobody can add to it, us included.</li></ul>
    <T head={['Stock', 'Address on Base']} rows={STOCKS.map((s) => [`${s.symbol}, ${s.name}`, <code key="a">{s.token}</code>])} />
    <h2>Good to know</h2><ul><li>Coinbase issues these tokens for eligible people outside the United States. Check that you may hold and trade them where you live.</li><li>They trade around the clock, but their price feeds stop when the exchange closes. Over a weekend the market can move more than 3% away, and then sales wait until Monday.</li><li>Payments from a stock start at $0.50. The pool takes its own trading fee, and selling can be taxed.</li><li>Tokenized ETFs, such as the iShares funds, are not here yet. Coinbase lists no price feed for them, and we do not sell anything without one.</li><li>Copies with the same ticker exist. Rovix only ever matches the address.</li></ul></> },
  { slug: 'earn', group: 'Money', title: 'Earn', about: 'Lend idle USDC. What it earns pays for AI.', body: <>
    {!EARN_ON && <p><b>Not open yet.</b> The contract is built, tested, and rehearsed against the real vault on Base. It is not deployed.</p>}
    <p>You lend USDC from your wallet through one vault. What it earns pays for your agents&rsquo; AI calls, before they touch their own money. You can take your deposit out when you like.</p>
    {!MODELS_ON && <p>AI models are not open yet. Until they are, what you earn adds up and is yours to take out.</p>}
    <h2>Where the money goes</h2><p>Into <a href={`https://app.morpho.org/base/vault/${EARN.vault}`}>Gauntlet USDC Prime</a> on Morpho, which lends it mostly against Bitcoin and Ether. The rate changes every day. The console shows what it paid over the last 30 days, which is not a promise.</p>
    <h2>Who can do what</h2><T head={['Action', 'You', 'Rovix']} rows={[['Take out the deposit', 'Any time', 'Never'], ['Spend what it earned', 'Any time', 'Only on AI your agents used'], ['Turn that off', 'Any time', 'n/a'], ['Pause taking money out', 'n/a', 'Never']]} />
    <p>The contract refuses any charge that would leave less than you put in, and a charge can only go to Rovix&rsquo;s revenue contract. Our server counts the AI calls, and your agents&rsquo; limits still apply to them.</p>
    <h2>What can go wrong</h2><ul><li>If borrowers fail and the collateral does not cover it, the vault loses money and so do you. Nobody insures it.</li><li>Morpho, the vault or our contract could have a flaw.</li><li>On a day when most of the money is out on loan, you may have to wait. You can also leave with your share of the vault and redeem it there later.</li></ul>
    <h2>Why not stocks</h2><p>On Base, tokenized stocks can be used as collateral, but nobody can borrow them, so lending one earns nothing. Products that show a yield on stocks borrow USDC against them and lend it again. That can force a sale when the price falls, so we left it out.</p></> },
  { slug: 'trade', group: 'Money', title: 'Trade', about: 'Let an agent trade, with pretend or real money.', body: <>
    <p>Open a desk under <Link href="/app/trade">Trade</Link> and give it to an agent. Practice desks use live prices and pretend money. {TRADE.open ? 'Real desks hold your USDC and trade on Base.' : 'Desks with real money are coming.'}</p>
    <h2 id="real">With real money</h2>
    <p>A real desk is its own contract on Base, funded from your wallet. Only you can take money out of it. You choose how much it gets.</p>
    <T head={['Action', 'You', 'Your agent', 'Rovix']} rows={[['Take money out', 'Any time', 'Never', 'Never'], ['Trade', 'Sell, any time', 'By signing each trade', 'Only if you chose a plan'], ['Change a limit', 'Any time', 'Never', 'Never'], ['Freeze', 'Any time', 'Never', 'Can stop sending trades'], ['Stop you leaving', 'n/a', 'Never', 'Never']]} />
    <p>What a trade buys always lands back on the desk, so no trade can pay anyone else. There is no Rovix fee on trades. You pay the pool&rsquo;s own fee, and Rovix covers the network fee.</p>
    <p>You can lose what you put in. Limits slow a loss down, but a price can fall further before the next trade, and the contract could have a flaw.</p>
    <h2>Limits</h2><T head={['Limit', 'Practice', 'Real money']} rows={[['One trade', '$1,000', '$100'], ['One day, buying and selling together', '$2,000', '$300'], ['Furthest from the market price', '1%', '1%'], ['Loss in a month before it stops buying', '10%', '10%']]} />
    <p>These are where each starts. Change them when you open a desk or later. With real money the contract checks them on every trade, and a month is 30 days. Freeze stops every trade at once. After the loss limit it can still sell.</p>
    <h2>Prices</h2><p>Trades use one deep pool per market, at its own price and fee. A trade is refused if that is too far from the Chainlink price, or if the Chainlink price is old. A large trade moves the price. Practice does not show that, so it can look better than real.</p>
    <p>Markets: {MARKETS.map((m) => m.symbol).join(', ')}. ETH is held as WETH. Stocks trade best while the US market is open, and are not offered in the United States. That goes by where the owner last opened this site from, wherever the agent runs. Selling always works.</p>
    <h2>Let your agent trade</h2><p>With the <Link href="/docs/mcp">MCP server</Link>, ask it to look at its desk and trade. In code:</p>
    <Code label="A trade">{`const desk = await agent.desk() // desk.practice says if the money is pretend
await agent.trade({ market: 'ETH', side: 'buy', usd: 25_000_000n }) // $25`}</Code>
    <p>The same call works on both kinds of desk. With real money the SDK signs the trade with the agent&rsquo;s key, for an exact amount in and the least that may come out.</p>
    <h2>Ready-made plans</h2><p>A little every day, buy the dips, or follow the trend. Each acts once a day on the last closing price, inside the same limits. With real money you allow Rovix to make these trades, and can stop that by freezing or closing the desk. The contract holds those trades to your limits, not to the plan itself. Rovix sends up to 100 trades a day for one account. Test one on up to 120 days of past closes first. The test decides on one day&rsquo;s close and trades at the next, so it never uses a price it could not have known. It is still only the past.</p>
    <h2>Public page</h2><p>You can share a desk with a link. It says at the top whether the money is real, and never whose it is. Real trades are on Base, though, so someone could match them to your wallet.</p></> },
  { slug: 'api', group: 'Reference', title: 'API reference', about: 'Every endpoint at /api/v1.', body: <>
    <p>Amounts are text in USDC base units: <code>&quot;1000000&quot;</code> is one dollar. Times are ISO 8601. Errors look like this:</p>
    <Code label="Error">{`{ "error": { "code": "over_daily_budget", "message": "This would go over the agent's daily budget.", "check": "daily" } }`}</Code>
    <h2>Signing in</h2><T head={['Who', 'How']} rows={[['Owner', 'A wallet signature starts a browser session.'], ['Your server', <><code>Authorization: Bearer rvx_...</code> with the read or provider permission.</>], ['Agent', 'Signs each request with its own key. The SDK does this.']]} />
    <h2>Agents</h2><T head={['Endpoint', 'Does']} rows={[[<code key="1">GET /agent</code>, 'Its own money and limits'], [<code key="2">POST /quotes</code>, 'Price, fee and permission'], [<code key="3">POST /payments</code>, 'Pay. Waits for the result unless wait is false'], [<code key="4">GET /agent/payments</code>, 'Its payments'], [<code key="5">GET /agent/payments/:id</code>, 'One payment'], [<code key="6">GET /agent/link</code>, 'Whose agent this key is, once approved'], [<code key="7">POST /agent/ai-key</code>, 'A new key for AI models'], [<code key="8">GET /agent/desk</code>, 'Its desk'], [<code key="9">POST /agent/trades/quote</code>, 'What to sign for a trade'], [<code key="10">POST /agent/trades</code>, 'Make it']]} />
    <h2>AI models</h2><p>These two are at <code>/v1</code>, use the agent&rsquo;s AI key, and answer the way OpenAI&rsquo;s API does.</p><T head={['Endpoint', 'Does']} rows={[[<code key="1">GET /v1/models</code>, 'Models and prices, no key needed'], [<code key="2">POST /v1/chat/completions</code>, 'Ask a model, streaming or not']]} />
    <h2>Owners (read permission)</h2><T head={['Endpoint', 'Does']} rows={[[<code key="1">GET /account</code>, 'Balances, totals and agents'], [<code key="2">GET /agents, /agents/:id</code>, 'Agents with limits and use'], [<code key="3">GET /payments</code>, 'Filter by agent, status, before, limit'], [<code key="4">GET /payments/export</code>, 'CSV'], [<code key="5">GET /account/money</code>, 'Deposits, withdrawals, credits'], [<code key="6">GET /account/ledger</code>, 'Double entries'], [<code key="7">GET /account/reconciliation</code>, 'Last comparison with the chain'], [<code key="8">GET /ai/calls</code>, 'AI calls, by agent'], [<code key="9">GET /stocks</code>, 'Stocks held and who may use them']]} />
    <p>Changing a name or service types, and pausing, need the owner&rsquo;s session: <code>PATCH /agents/:id</code>. Everything that moves money or changes a limit is a transaction from the owner&rsquo;s wallet, so there is no endpoint for it.</p>
    <h2>Providers (provider permission)</h2><T head={['Endpoint', 'Does']} rows={[[<code key="1">GET /provider</code>, 'Services, earnings and payments'], [<code key="2">POST /provider/services</code>, 'Add a service'], [<code key="3">PUT /provider/services/:id</code>, 'Change a service'], [<code key="4">POST /payment-requests</code>, 'Ask for a payment'], [<code key="5">POST /receipts/:id/consume</code>, 'Accept a receipt, once'], [<code key="6">POST /refunds</code>, 'Refund a payment'], [<code key="7">POST /provider/collect</code>, 'Collect credits now']]} />
    <h2>Public</h2><T head={['Endpoint', 'Does']} rows={[[<code key="1">GET /health</code>, 'Network, contracts and status'], [<code key="2">GET /services</code>, 'Services open to agents'], [<code key="3">GET /payment-requests/:id</code>, 'What a request asks for'], [<code key="4">GET /receipts/:id</code>, 'A receipt and its proof'], [<code key="5">GET /transparency</code>, 'Revenue and reserves'], [<code key="6">GET /record</code>, 'Totals, seals and the latest receipts'], [<code key="7">GET /identities/:id</code>, 'A public agent\u2019s ERC-8004 file'], [<code key="8">GET /identities/:id/record</code>, 'Its daily statements'], [<code key="9">GET /statements/:id</code>, 'One statement, exactly as hashed'], [<code key="10">GET /trade/prices/:market</code>, 'Daily closes, such as ETH'], [<code key="11">GET /trade/public/:id</code>, 'A desk its owner shared']]} />
    <h2>Limits</h2><p>1,200 requests a minute per agent and 3,000 per IP address. Over that you get <code>429</code> with a <code>Retry-After</code> header.</p></> },
  { slug: 'security', group: 'Reference', title: 'Security', about: 'Who holds what power, and what could go wrong.', body: <>
    <p>Rovix is built so that no key of ours can empty a customer&rsquo;s account. The one thing we can charge for without an agent&rsquo;s signature is AI use, and your contract keeps that to a daily limit you set for each agent. The contracts and the ledger are tested together on every change, including with random sequences of actions that check the money still adds up. Software can still fail, so keep in an account only what your agents need.</p>
    <h2>Roles</h2><T head={['Role', 'Can', 'Cannot']} rows={[['Owner', 'Everything on their account', 'Touch anyone else\u2019s'], ['Agent key', 'Sign payments within its limits', 'Change limits, withdraw, or see other agents\u2019 money'], ['Operator (our server)', 'Submit signed payments, charge up to 1.5%, collect signed credit totals, charge for AI use where you allow it, up to your daily limit for it', 'Pay anyone else, change a limit, withdraw'], ['Protocol admin', 'Announce a new operator, which can start two days later. Remove one at once. Lower the fee, pause payments, take out what Rovix has earned', 'Withdraw or freeze customer money, block withdrawals, raise the fee past 1.5%, or start an operator without the two days']]} />
    <h2>If our server were taken over</h2><p>An attacker could refuse or delay payments, show wrong figures, and charge up to the 1.5% fee the agent signed. For agents allowed to use AI models, they could also charge for calls that never happened, up to the daily AI limit you gave each agent. That money can only land in Rovix&rsquo;s revenue contract, which our server has no key to. We can remove a stolen key at once. They could not take account balances. They could also use up what a deposit has earned under Earn, but never the deposit, and could make trades on desks whose owner chose a ready-made plan, inside that desk&rsquo;s limits. For credits, moving money still needs a signature from the agent&rsquo;s key.</p>
    <h2>If our admin wallet were taken over</h2><p>A thief could pause payments, which never stops a withdrawal, and could announce an operator of their own. That is public on Base for two days before it can do anything, and then it could only do what is said above. Set an agent&rsquo;s AI limit to what you can live with, or turn AI off for it.</p>
    <h2>If an agent&rsquo;s key leaked</h2><p>The thief could spend that agent&rsquo;s share, up to its limits, until you lock it or make a new setup. Approved payees make this far less useful to them. On a trading desk they could not take money out, but they could make bad trades, inside its limits. See <Link href="/docs/agents">Agents</Link>.</p>
    <h2>Keeping the books honest</h2><ul><li>Entries that do not balance are refused by the database itself, as are edits and deletions.</li><li>No balance can go below zero, even by a coding mistake.</li><li>Every account is compared with the chain at the same block. A mismatch stops its payments.</li></ul>
    <h2>Reporting a problem</h2><p>Use <a href="https://github.com/rovix-dev/rovix/security">private reporting on GitHub</a>. Please do not open a public issue for something exploitable.</p></> },
  { slug: 'status', group: 'Reference', title: 'What works today', about: 'Built, waiting and planned.', body: <>
    <h2>Working</h2><ul>{MODELS_ON && <li>AI models with one key, and rovix/auto</li>}<li>Accounts, agents, limits, deposits and withdrawals</li><li>Payments from USDC, from credits and from 13 tokenized stocks</li><li>Receipts, sealed on Base every hour, and the public record</li><li>Public agents in ERC-8004, with daily statements</li><li>Rovix inside Claude and ChatGPT</li><li>Trading with pretend{TRADE.open && ' or real'} money, with limits, tests on the past and public pages</li>{EARN_ON && <li>Earn: lending whose earnings pay for AI</li>}<li>Refunds</li><li>Ledger, reconciliation and revenue reporting</li><li>Provider services, metered pricing and HTTP 402</li><li>API, SDK, MCP server and console</li><li><Link href="/token">$ROVIX</Link> on Base, at <code>{ROVIX.address}</code>, and lower fees for people who hold it</li></ul>
    <h2>Built and tested, waiting for something outside</h2><T head={['Part', 'Needs']} rows={[...(MODELS_ON ? [] : [['AI models with one key, and rovix/auto', 'A model provider whose terms allow it']]), ...(EARN_ON ? [] : [['Earn: lending whose earnings pay for AI', 'Its contract to be put on Base']]), ['Buy and burn', 'To be connected to $ROVIX']]} />
    <h2>Planned, not built</h2><ul>{!TRADE.open && <li>Trading with real money, on its own contract with the same limits</li>}<li>Staking $ROVIX for AI credits, and the $ROVIX and NVDAc pool</li><li>Paying AI charges straight from a stock</li><li>Tokenized ETFs, once they have price feeds</li><li>Recurring charges and notifications</li></ul></> },
];
