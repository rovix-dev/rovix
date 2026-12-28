// Drives the built site in a real browser against a local chain. Usage: npm run test:e2e
import { spawn } from 'node:child_process';
import { mkdirSync, rmSync } from 'node:fs';
import { chromium, type Page } from 'playwright-core';
import AxeBuilder from '@axe-core/playwright';
import { createWalletClient, http, toHex, numberToHex } from 'viem';
import { Rovix, RovixProvider } from '../packages/sdk/src/index';
import { startChain, deployProtocol, usd, user, TestStock, TestUSDC } from '../tests/chain';
import { RovixEarnAbi, RovixTradeAbi } from '../contracts/abi';
import { RovixEarnBytecode, RovixTradeBytecode } from '../contracts/abi/bytecode';
import { TestIdentity, TestReputation, TestVault } from '../contracts/abi/test';
import { createServer } from 'node:http';

const PORT = 3222, URL_ = `http://localhost:${PORT}`, OUT = process.env.E2E_OUT ?? '/tmp/rovix-e2e';
rmSync(OUT, { recursive: true, force: true }); mkdirSync(OUT, { recursive: true });
const c = await startChain({ port: 8545, blockTime: 1 }), d = await deployProtocol(c), owner = user(2), seller = user(3);
await c.write(d.admin, d.usdc, TestUSDC.abi, 'mint', [owner.address, usd(5000)]);
const identity = await c.deploy(d.admin, TestIdentity.abi, TestIdentity.bytecode), reputation = await c.deploy(d.admin, TestReputation.abi, TestReputation.bytecode, [identity]);
const vault = await c.deploy(d.admin, TestVault.abi, TestVault.bytecode, [d.usdc]), earn = await c.deploy(d.admin, RovixEarnAbi, RovixEarnBytecode, [d.protocol, vault]), trading = await c.deploy(d.admin, RovixTradeAbi, RovixTradeBytecode, [d.protocol, [{ token: d.stock, pool: d.pool, feed: d.feed, maxAge: 100_000 }], 2n ** 256n - 1n]), wave = (n: number) => Array.from({ length: 91 }, (_, i) => Math.round(n * (1 + 0.1 * Math.sin(i / 7) + i / 900)));
rmSync('/tmp/rovix-e2e-db', { recursive: true, force: true });
// A stand-in for the model service.
const service = createServer((req, res) => { let t = ''; req.on('data', (x) => (t += x)); req.on('end', () => res.end(JSON.stringify(req.url === '/models' ? { data: [['acme/quick', 40, 0.2, 0.8], ['acme/deep', 70, 4, 20]].map(([id, s, i, o]: any) => ({ id, name: id, context_length: 128000, pricing: { prompt: String(i / 1e6), completion: String(o / 1e6) }, supported_parameters: ['tools'], architecture: { input_modalities: ['text'], output_modalities: ['text'] }, benchmarks: { artificial_analysis: { intelligence_index: s } } })) } : { choices: [{ index: 0, message: { role: 'assistant', content: 'Hello' }, finish_reason: 'stop' }], usage: { prompt_tokens: 900, completion_tokens: 400 } }))); }).listen(3299);
const web = spawn('node', ['node_modules/next/dist/bin/next', 'start', '-p', String(PORT)], { env: { ...process.env, NEXT_PUBLIC_ROVIX_PROTOCOL: d.protocol, ROVIX_RPC_URL: c.rpcUrl, ROVIX_EMBEDDED_DB: '/tmp/rovix-e2e-db', DATABASE_URL: process.env.TEST_DATABASE_URL ?? '', ROVIX_OPERATOR_KEY: toHex(d.operator.getHdKey().privateKey!), CRON_SECRET: 's3cret', ROVIX_MODELS_URL: 'http://127.0.0.1:3299', ROVIX_MODELS_KEY: 'test', ROVIX_LOCAL_IDENTITY: identity, ROVIX_LOCAL_REPUTATION: reputation, ROVIX_LOCAL_EARN: earn, ROVIX_LOCAL_VAULT: vault, ROVIX_LOCAL_PRICES: JSON.stringify({ ETH: wave(2000), cbBTC: wave(60_000), NVDAc: [...wave(150).slice(0, -1), 150] }), ROVIX_LOCAL_TRADE: trading } as any, stdio: ['ignore', 'inherit', 'inherit'] });
const problems: string[] = [], ok = (m: string) => console.log('  ok', m), fail = (m: string) => { problems.push(m); console.log('  XX', m); };
const browser = await chromium.launch({ executablePath: process.env.CHROME ?? '/usr/bin/google-chrome', args: ['--no-sandbox'] });
const finish = async () => { await browser.close(); web.kill(); service.close(); c.stop(); };

let slow = 0; // How long the owner takes to confirm.
async function context(who: typeof owner | null, viewport = { width: 1440, height: 900 }) {
  const ctx = await browser.newContext({ viewport, hasTouch: viewport.width < 900, isMobile: viewport.width < 900, permissions: ['clipboard-read', 'clipboard-write'] });
  if (who) {
    const w = createWalletClient({ account: who, chain: c.chain, transport: http(c.rpcUrl) });
    await ctx.exposeFunction('__wallet', async (m: string, p: any[]) => {
      if (m === 'eth_accounts' || m === 'eth_requestAccounts') return [who.address];
      if (m === 'eth_chainId') return numberToHex(31337);
      if (m === 'personal_sign') return who.signMessage({ message: { raw: p[0] } });
      if (m === 'eth_sendTransaction') { if (slow) await new Promise((r) => setTimeout(r, slow)); return w.sendTransaction({ to: p[0].to, data: p[0].data, value: p[0].value ? BigInt(p[0].value) : undefined } as any); }
      return c.pub.request({ method: m, params: p } as any);
    });
    // Plain text, because the TypeScript runner adds helpers the page does not have.
    await ctx.addInitScript({ content: 'window.ethereum = { request: (a) => window.__wallet(a.method, a.params || []), on() {}, removeListener() {} };' });
  }
  const page = await ctx.newPage();
  page.on('console', (m) => { if (m.type() === 'error' && !/401 \(|status of 404/.test(m.text())) fail(`console on ${page.url()}: ${m.text().slice(0, 240)}`); });
  page.on('pageerror', (e) => fail(`page error on ${page.url()}: ${e.message}`));
  return page;
}
async function look(page: Page, name: string, full = true) {
  await page.waitForTimeout(350);
  const wide = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  if (wide > 1) fail(`${name}: page scrolls sideways by ${wide}px`);
  const axe = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze();
  for (const v of axe.violations) fail(`${name}: accessibility ${v.id} (${v.nodes.length}) ${v.nodes[0].target} ${v.nodes[0].failureSummary?.split('\n')[1]?.trim().slice(0, 180) ?? ''}`);
  await page.screenshot({ path: `${OUT}/${name}.png`, fullPage: full });
}

try {
  for (let i = 0; i < 60; i++) { try { if ((await fetch(`${URL_}/api/v1/health`)).ok) break; } catch {} await new Promise((r) => setTimeout(r, 300)); }
  console.log('Console'); const page = await context(owner), dlg = page.getByRole('dialog'), done = (t: string | RegExp) => page.getByRole('status').getByText(t).waitFor({ timeout: 30_000 });
  await page.goto(`${URL_}/app`); await page.getByRole('heading', { name: 'Open your account' }).waitFor(); await look(page, 'c1-connect');
  await page.getByRole('button', { name: 'Wallet in this browser' }).click();
  await page.getByRole('heading', { name: 'One confirmation left' }).waitFor(); await look(page, 'c2-open'); await page.getByRole('button', { name: 'Open account' }).click();
  await page.getByRole('heading', { name: 'Next: add usdc' }).waitFor({ timeout: 30_000 }); ok('connected, signed in and opened an account in two taps'); await look(page, 'c3-empty');

  await page.getByRole('link', { name: 'Add USDC' }).first().click(); await dlg.getByLabel('Amount').fill('9999'); await dlg.getByText('The most you can use here').waitFor(); await dlg.getByLabel('Amount').fill('500'); await look(page, 'c4-add', false);
  await dlg.getByRole('button', { name: 'Add $500.00' }).click(); await done('$500.00 added'); ok('added USDC');

  const agents: Record<string, Record<string, string>> = {};
  const addAgent = async (name: string, per: string, day: string, month: string, share: string, first?: boolean) => {
    await page.goto(`${URL_}/app/agents?do=add`);
    await dlg.getByRole('button', { name: 'Create agent' }).click(); await dlg.getByText('Give the agent a name.').waitFor();
    await dlg.getByLabel('Name').fill(name); await dlg.getByLabel('Money it can use').fill(share); if (first) await look(page, 'c5-add-agent', false);
    await dlg.getByText('Change its limits').click(); await dlg.getByLabel('One payment', { exact: true }).fill(per); await dlg.getByLabel('One day', { exact: true }).fill(day); await dlg.getByLabel('30 days', { exact: true }).fill(month); if (first) await look(page, 'c5-limits', false);
    await dlg.getByRole('button', { name: 'Create agent' }).click(); await dlg.getByRole('heading', { name: `${name} is ready` }).waitFor({ timeout: 30_000 });
    // Dropping the page here, as a phone may, must not lose the agent's setup.
    if (name === 'Market data') { await page.reload(); await dlg.getByRole('heading', { name: `${name} is ready` }).waitFor({ timeout: 30_000 }); ok('a dropped page comes back to the same setup'); }
    if (first) { await look(page, 'c6-ready', false); await dlg.getByRole('button', { name: 'Send a test payment' }).click(); await done('It works. 5 cents went back to your wallet'); ok('sent a test payment without any code'); await look(page, 'c6-tested', false); }
    await dlg.getByRole('radio', { name: 'My own code' }).click(); await dlg.getByText('See what is in it').click(); const env = await dlg.locator('pre').innerText(); agents[name] = Object.fromEntries(env.split('\n').map((l) => l.split(/=(.*)/s).slice(0, 2)));
    await dlg.getByRole('button', { name: 'Done' }).click(); await page.getByRole('link', { name, exact: true }).waitFor({ timeout: 30_000 });
    if (await page.evaluate(() => sessionStorage.getItem('rovix-new-agent'))) fail('the key was left behind after setup');
  };
  // The owner taps outside, then closes the form, while the wallet is still asking. The agent still ends in its setup.
  { const p = await context(owner, { width: 390, height: 844 }); await p.context().addCookies((await page.context().storageState()).cookies); const pd = p.getByRole('dialog'); slow = 2500;
    await p.goto(`${URL_}/app/agents?do=add`); await pd.getByLabel('Name').fill('Early bird'); await pd.getByText('in your account and').waitFor(); await look(p, 'c5-phone-add', false); await pd.getByRole('button', { name: 'Create agent' }).click(); await pd.getByText('Give it at least $1').waitFor(); await pd.getByLabel('Money it can use').fill('5'); await pd.getByRole('button', { name: 'Create agent' }).click(); await pd.getByRole('button', { name: 'Wallet in this browser' }).click(); await pd.getByText('Confirm in your wallet').waitFor(); await p.waitForTimeout(700);
    await p.mouse.click(300, 90); await p.waitForTimeout(200); if (!await pd.getByText('Confirm in your wallet').count()) fail('a stray tap closed the form'); await pd.getByRole('button', { name: 'Close' }).click();
    await pd.getByRole('heading', { name: 'Early bird is ready' }).waitFor({ timeout: 30_000 }); await look(p, 'c5-phone-ready', false); ok('a stray tap or a closed form does not lose the setup'); await pd.getByRole('button', { name: 'Close' }).click();
    await p.getByRole('link', { name: 'Early bird', exact: true }).waitFor(); await look(p, 'c5-phone-card'); await p.getByRole('button', { name: 'Get its setup' }).click(); await pd.getByRole('button', { name: 'Copy setup' }).click(); await pd.getByRole('button', { name: 'Done' }).click(); await p.getByRole('link', { name: 'Open' }).click(); await p.getByRole('button', { name: 'Change', exact: true }).click();
    await pd.getByLabel('Money it can use').fill('510'); await pd.getByText('$10.00 of this comes from your wallet').waitFor(); await look(p, 'c5-phone-give', false); await pd.getByRole('button', { name: 'Give it $510.00' }).click(); await pd.getByText('Confirm 1 of 2').waitFor(); await pd.getByText('Confirm 2 of 2').waitFor({ timeout: 30_000 }); await p.getByRole('status').getByText('Early bird can use $510.00').waitFor({ timeout: 30_000 }); ok('gave an agent money straight from the wallet');
    slow = 0; await p.getByRole('button', { name: 'Change', exact: true }).click(); await pd.getByLabel('Money it can use').fill('0'); await pd.getByText('$510.00 goes back to your account').waitFor(); await pd.getByRole('button', { name: 'Give it $0.00' }).click(); await p.getByText('Needs money').waitFor({ timeout: 30_000 }); await p.getByRole('link', { name: 'All agents' }).click(); await p.getByRole('button', { name: 'Give it money' }).waitFor(); await look(p, 'c5-phone-empty'); await p.context().close(); }
  await addAgent('Research', '10', '40', '300', '120', true); await addAgent('Coding', '25', '80', '600', '180'); await addAgent('Market data', '2', '10', '100', '45'); ok('created three agents');

  console.log('Seller'); const shop = await context(seller), sd = shop.getByRole('dialog');
  await shop.goto(`${URL_}/app`); await shop.getByRole('button', { name: 'Wallet in this browser' }).click(); await shop.getByRole('button', { name: 'Open account' }).click(); await shop.getByRole('heading', { name: 'Next: add usdc' }).waitFor({ timeout: 30_000 });
  await shop.goto(`${URL_}/app/agents?do=add`); await sd.getByRole('heading', { name: 'Add USDC first' }).waitFor(); await look(shop, 'c5-no-money', false); ok('with no money anywhere, says where to send some');
  await shop.goto(`${URL_}/app/selling`); await shop.getByRole('button', { name: 'Start selling' }).click(); await sd.getByLabel('Name').fill('Paper Search'); await sd.getByRole('button', { name: 'Save profile' }).click();
  await shop.getByRole('button', { name: 'Add a service' }).click(); await sd.getByLabel('Name').fill('Paper search'); await sd.getByLabel('Type').selectOption('research'); await sd.getByLabel('Price', { exact: true }).fill('0.05'); await sd.getByRole('button', { name: 'Save service' }).click(); await shop.getByRole('button', { name: 'Copy ID' }).click();
  const serviceId = await shop.evaluate(() => navigator.clipboard.readText());
  await shop.getByRole('button', { name: 'Create a key' }).click(); await sd.getByLabel('Name').fill('server'); await sd.getByRole('button', { name: 'Create key' }).click(); const apiKey = await sd.locator('pre').innerText(); ok('set up a service and an API key');

  console.log('Agent over HTTP'); const agent = Rovix.fromEnv(agents.Research), provider = new RovixProvider({ apiKey, serviceId, apiUrl: URL_ });
  const paid = await agent.pay({ requestId: (await provider.createRequest()).id }); if (paid.status !== 'settled') fail(`payment is ${paid.status}`); await agent.pay({ payee: user(5).address, amount: usd(7.5) }); await Rovix.fromEnv(agents.Coding).pay({ payee: user(6).address, amount: usd(19.2) });
  await agent.pay({ payee: user(5).address, amount: usd(11) }).then(() => fail('an over-limit payment went through'), (e) => e.code === 'over_payment_limit' ? ok('refused a payment over the limit') : fail(e.message)); ok('paid a service and an address');

  await page.goto(`${URL_}/app/credits`); await page.getByRole('button', { name: 'Buy credits' }).click(); await dlg.getByLabel('Amount').fill('30'); await dlg.getByRole('button', { name: 'Buy credits' }).click(); await done('Credits bought');
  await page.getByRole('button', { name: 'Give to an agent' }).click(); await dlg.getByLabel('Agent').selectOption({ label: 'Research' }); await dlg.getByLabel('Amount').fill('20'); await dlg.getByRole('button', { name: 'Give credits' }).click(); await done('Research has the credits');
  for (let i = 0; i < 12; i++) await agent.pay({ requestId: (await provider.createRequest()).id }); ok('bought credits and made 12 credit payments');
  await page.getByRole('button', { name: 'Swap back to USDC' }).click(); await dlg.getByLabel('Amount').fill('5'); await dlg.getByText('$4.90').waitFor(); await dlg.getByRole('button', { name: 'Swap back' }).click(); await done('USDC is back in your account'); await look(page, 'c7-credits');
  await shop.goto(`${URL_}/app/selling`); await shop.getByRole('button', { name: /Collect .* now/ }).click(); await shop.getByRole('status').getByText('Collected to your payout address').waitFor({ timeout: 30_000 }); await look(shop, 'c8-selling'); ok('seller collected');

  await page.goto(`${URL_}/app/agents`); await page.getByRole('link', { name: 'Coding', exact: true }).waitFor(); await page.locator('.chan', { hasText: 'Market data' }).getByRole('button', { name: 'Pause' }).click(); await done('Market data is paused');
  await Rovix.fromEnv(agents['Market data']).pay({ payee: user(5).address, amount: usd(1) }).then(() => fail('a held agent paid'), (e) => e.code === 'agent_suspended' ? ok('hold stops payments at once') : fail(e.message)); await page.waitForTimeout(5200); await look(page, 'c9-agents'); await page.goto(`${URL_}/app`); await page.locator('.pays button').first().waitFor(); await look(page, 'c9-overview'); await page.getByRole('navigation', { name: 'Console' }).getByRole('link', { name: 'Agents' }).click();
  await page.getByRole('link', { name: 'Research', exact: true }).click(); await page.getByRole('heading', { name: 'Limits' }).waitFor(); await page.getByLabel('One payment', { exact: true }).fill('500'); await page.getByText('One payment cannot be more than one day.').waitFor(); await page.getByLabel('One payment', { exact: true }).fill('12'); await page.getByLabel('Only pay addresses I approve').check(); await page.getByLabel('Approved addresses').fill(seller.address); await look(page, 'c10-agent');
  await page.getByRole('button', { name: 'Save limits' }).click(); await done('Limits updated');
  await agent.pay({ payee: user(5).address, amount: usd(1) }).then(() => fail('an unapproved payee was paid'), (e) => e.code === 'payee_not_approved' ? ok('new limits apply at once') : fail(e.message));
  await page.getByText('Lock, rename or close').click(); await page.getByRole('button', { name: 'Lock', exact: true }).click(); await done('Research is locked'); await page.getByRole('button', { name: 'Unlock' }).click(); await done('Research can spend again');
  await page.getByRole('button', { name: 'Move to another' }).click(); await dlg.getByLabel('Amount').fill('10'); await dlg.getByRole('button', { name: 'Move money' }).click(); await done(/\$10.00 moved/); ok('suspended, resumed and moved money');

  await page.goto(`${URL_}/app/payments`); await page.locator('.pays button').first().click(); await look(page, 'c11-payment', false); await dlg.getByText('Details').click(); await dlg.getByText('Where the money moved').waitFor(); await dlg.getByRole('link', { name: 'Open receipt' }).click(); await page.getByText('Yes, checked in your browser').waitFor(); await look(page, 'c12-receipt'); ok('receipt verifies in the browser');
  await page.goto(`${URL_}/app/payments`); await page.locator('.pays button').first().waitFor(); await page.getByLabel('Status').selectOption('failed'); await page.getByText('Nothing matches').waitFor(); await page.getByLabel('Status').selectOption(''); await look(page, 'c13-payments');
  await page.goto(`${URL_}/app/money`); await page.getByRole('button', { name: 'Withdraw' }).click(); await dlg.getByLabel('Amount').fill('25'); await dlg.getByRole('button', { name: 'Withdraw $25.00' }).click(); await done('$25.00 withdrawn'); await page.waitForTimeout(5200); await look(page, 'c14-money'); ok('withdrew');
  await page.goto(`${URL_}/app/settings`); await page.getByText('Signed in as').waitFor(); await look(page, 'c15-settings'); await page.getByText('Advanced').click(); await page.getByText('They match.').waitFor({ timeout: 30_000 }); await look(page, 'c15-advanced'); ok('settings stay simple, and the books match');

  // Signed in, but no wallet remembered here: it is asked for only when something needs it, and the action carries on.
  await page.evaluate(() => localStorage.clear()); await page.goto(`${URL_}/app/money?do=withdraw`); await dlg.getByLabel('Amount').fill('1'); await dlg.getByRole('button', { name: 'Withdraw $1.00' }).click();
  await page.getByRole('heading', { name: 'Connect your wallet' }).waitFor(); await look(page, 'c16-ask-wallet', false); await page.getByRole('button', { name: 'Wallet in this browser' }).click(); await done('$1.00 withdrawn'); ok('asked for the wallet only when it was needed');

  // One balance: the same agent uses AI models with the key from its setup, and pays from a stock its owner holds.
  await page.goto(`${URL_}/app/agents`); await page.getByRole('link', { name: 'Coding', exact: true }).click(); await page.getByText('Key ending in').waitFor();
  const chat = (key: string, content: string) => fetch(`${agents.Coding.OPENAI_BASE_URL}/chat/completions`, { method: 'POST', headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' }, body: JSON.stringify({ model: 'rovix/auto', messages: [{ role: 'user', content }] }) });
  const easy = await chat(agents.Coding.OPENAI_API_KEY, 'Hello'), hard = await chat(agents.Coding.OPENAI_API_KEY, 'Debug this race condition step by step and prove the fix:\n```ts\nfunction a() {}\n```'); if (easy.headers.get('x-rovix-model') !== 'acme/quick' || hard.headers.get('x-rovix-model') !== 'acme/deep') fail(`auto chose ${easy.headers.get('x-rovix-model')} and ${hard.headers.get('x-rovix-model')}: ${await easy.text()}`); else ok('one key reached two models, chosen by how hard the question was');
  await page.reload(); await page.getByRole('heading', { name: 'AI calls' }).waitFor(); await page.getByRole('button', { name: /acme\/deep/ }).click(); await look(page, 'c18-ai-call', false); await dlg.getByRole('link', { name: 'Open receipt' }).click(); await page.getByText('Yes, checked in your browser').waitFor(); await page.getByText('acme/deep').waitFor(); await look(page, 'c18-ai-receipt');
  await page.goto(`${URL_}/app/agents`); await page.getByRole('link', { name: 'Coding', exact: true }).click(); await page.getByRole('button', { name: 'New key', exact: true }).click(); await look(page, 'c18-ai-key', false); await dlg.getByRole('button', { name: 'Make a new key' }).click(); await dlg.locator('pre').waitFor(); await look(page, 'c18-ai-key-made', false); const next = (await dlg.locator('pre').innerText()).match(/rvx_ai_\S+/)![0]; await dlg.getByRole('button', { name: 'Done' }).click();
  if ((await chat(agents.Coding.OPENAI_API_KEY, 'Hi')).status !== 401 || !(await chat(next, 'Hi')).ok) fail('the old AI key still works, or the new one does not'); else ok('a new AI key replaces the old one');
  await page.goto(`${URL_}/app/payments`); await page.getByRole('radio', { name: 'AI calls' }).click(); await page.getByRole('button', { name: /acme\/quick/ }).first().waitFor(); await look(page, 'c18-ai-calls');

  const d0 = agents.Coding.ROVIX_ACCOUNT as `0x${string}`; await page.goto(`${URL_}/app/money`); await page.getByText('Pay with stocks you hold').click(); await page.getByText('NVDAc').first().waitFor(); await look(page, 'c19-stocks-empty');
  await c.write(d.admin, d.stock, TestStock.abi, 'mint', [d0, 2n * 10n ** 8n]); await page.reload(); await page.getByRole('heading', { name: 'Stocks', exact: true }).waitFor(); await page.getByText('2 NVDAc, about $300.00').waitFor(); await look(page, 'c19-stocks');
  await page.goto(`${URL_}/app/agents`); await page.getByRole('link', { name: 'Coding', exact: true }).click(); await page.getByText('It cannot pay with them yet.').waitFor(); await page.locator('tr', { hasText: 'It cannot pay with them yet.' }).getByRole('button', { name: 'Change' }).click(); await dlg.getByLabel('Shares of NVDAc').fill('0.5'); if (await dlg.getByRole('button', { name: 'Save' }).isEnabled()) fail('stocks could be allowed without saying they are permitted'); await dlg.getByRole('checkbox').check(); await dlg.getByText('About $75.00').waitFor(); await look(page, 'c19-budget', false); await dlg.getByRole('button', { name: 'Save' }).click(); await done('Coding can pay with NVDAc'); await page.getByText('0.5 NVDAc').waitFor();
  const settled = await Rovix.fromEnv(agents.Coding).pay({ payee: user(5).address, amount: usd(12) }, { stock: 'NVDAc' }); if (settled.rail !== 'stock' || settled.status !== 'settled') fail(`stock payment ${settled.status}`); else ok('paid a $12 bill from a stock');
  await page.goto(`${URL_}/app/payments`); await page.locator('.pays button', { hasText: '$12.00' }).first().click(); await dlg.getByText('Details').click(); await dlg.getByText(/0\.08\d* (NVDAc|Stock), sold for it/).waitFor(); await look(page, 'c19-stock-payment', false);
  await page.goto(`${URL_}/app/money`); await page.locator('tr', { hasText: 'NVDAc' }).getByRole('button', { name: 'Withdraw' }).click(); await dlg.getByLabel('Shares').fill('1'); await dlg.getByRole('button', { name: 'Withdraw', exact: true }).click(); await done('1 NVDAc withdrawn'); ok('withdrew a stock');

  // An agent that makes its own key: it gives a link, the owner approves, nobody copies a key.
  const { connect } = await import('@rovix/sdk/node'), file = `/tmp/rovix-e2e/agent-${Date.now()}.json`; let link = '', shown = '';
  const waiting = connect({ apiUrl: URL_, name: 'Shopping agent', file, onLink: (l, k) => { link = l; shown = k; } }); while (!link) await new Promise((r) => setTimeout(r, 100));
  await page.goto(link); await dlg.getByRole('heading', { name: 'An agent wants to connect' }).waitFor(); await dlg.getByText(shown).waitFor(); await dlg.getByLabel('Money it can use').fill('3'); await look(page, 'c17-approve', false); await dlg.getByRole('button', { name: 'Approve' }).click(); await done('Shopping agent is connected');
  const linked = await waiting; await linked.pay({ payee: user(5).address, amount: usd(0.5) }, { rail: 'account' }); ok('an agent connected by link and paid');
  const cron = await fetch(`${URL_}/api/cron`), cron2 = await fetch(`${URL_}/api/cron`, { headers: { authorization: 'Bearer s3cret' } }); if (cron.status !== 401 || !cron2.ok) fail('cron auth'); else ok(`jobs ${JSON.stringify(await cron2.json())}`);

  await page.goto(`${URL_}/analytics`); await page.getByText('acme/deep').first().waitFor({ timeout: 30_000 }); await page.getByRole('heading', { name: 'Sealed every hour' }).waitFor(); await look(page, 'c20-record'); ok('the public record shows what was bought, and its seals');
  await page.goto(`${URL_}/app/settings`); await page.getByText('Advanced').click(); await page.getByText('They match.').waitFor({ timeout: 40_000 }); ok('the books still match after AI and stock payments');

  // Claude asks to connect. The owner says yes, and it can read the account from then on.
  const post = (path: string, body: any, h: Record<string, string> = {}) => fetch(URL_ + path, { method: 'POST', headers: { 'content-type': typeof body === 'string' ? 'application/x-www-form-urlencoded' : 'application/json', ...h }, body: typeof body === 'string' ? body : JSON.stringify(body) });
  const { createHash } = await import('node:crypto'), hidden = 'v'.repeat(50), where = ((await post('/mcp', {})).headers.get('www-authenticate') ?? '').match(/resource_metadata="([^"]+)"/)?.[1] ?? '', at = (await (await fetch(where)).json() as any).authorization_servers[0], about = await (await fetch(`${at}/.well-known/oauth-authorization-server`)).json() as any;
  const app = await (await fetch(about.registration_endpoint, { method: 'POST', body: JSON.stringify({ client_name: 'Claude', redirect_uris: [`${URL_}/docs`] }) })).json() as any;
  await page.goto(`${about.authorization_endpoint}?${new URLSearchParams({ client_id: app.client_id, redirect_uri: `${URL_}/docs`, response_type: 'code', code_challenge: createHash('sha256').update(hidden).digest('base64url'), code_challenge_method: 'S256', scope: 'wallet', state: 'x', resource: `${URL_}/mcp` })}`);
  await page.getByRole('heading', { name: 'Connect Claude?' }).waitFor(); await look(page, 'c21-allow'); await page.getByRole('button', { name: 'Connect', exact: true }).click(); await page.waitForURL(/docs\?code=/);
  const tok = await (await post('/oauth/token', new URLSearchParams({ grant_type: 'authorization_code', client_id: app.client_id, redirect_uri: `${URL_}/docs`, code: new URL(page.url()).searchParams.get('code')!, code_verifier: hidden }).toString())).json() as any;
  const dash = await (await post('/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'wallet_dashboard' } }, { authorization: `Bearer ${tok.access_token}` })).json() as any; if (!dash.result?.structuredContent?.agents?.length) fail(`dashboard: ${JSON.stringify(dash).slice(0, 200)}`); else ok('Claude connected and read the wallet dashboard');
  await page.goto(`${URL_}/app/settings`); await page.locator('tr', { hasText: 'Connected apps' }).getByRole('button', { name: 'Manage' }).click(); await dlg.getByText('Last used').waitFor(); await look(page, 'c21-apps', false); await dlg.getByRole('button', { name: 'Disconnect' }).click(); await done('Claude is disconnected');
  await page.goto(`${URL_}/app/agents`); await page.getByRole('link', { name: 'Coding', exact: true }).click(); await page.getByText('Lock, rename or close').click(); await page.getByRole('button', { name: 'Make public' }).click(); await look(page, 'c22-make-public', false); await dlg.getByRole('button', { name: 'Make public' }).click(); await done('Coding is public');
  await page.getByText('Lock, rename or close').waitFor(); if (!await page.getByRole('link', { name: 'See its page' }).isVisible()) await page.getByText('Lock, rename or close').click(); await page.getByRole('link', { name: 'See its page' }).click(); await page.getByText('None yet.').waitFor(); await look(page, 'c22-public-agent'); ok('made an agent public');

  // Idle USDC is lent out, and what it earns pays for AI before the agent's own money does.
  await page.goto(`${URL_}/app/money`); await page.getByText('Let idle USDC pay for AI').click(); await look(page, 'c23-earn-offer'); await page.getByRole('button', { name: 'Start earning' }).click(); await dlg.getByLabel('Amount').fill('100'); await look(page, 'c23-earn-add', false); await dlg.getByRole('button', { name: 'Lend $100.00' }).click(); await done('$100.00 is earning');
  await c.write(d.admin, d.usdc, TestUSDC.abi, 'mint', [vault, usd(3)]); const paidByYield = await chat(next, 'Hi again'); if (!paidByYield.ok) fail(`a call paid from earnings: ${await paidByYield.text()}`); await page.reload(); await page.getByText('spent on AI').waitFor(); await look(page, 'c23-earning'); ok('lent $100, and its earnings paid for an AI call');
  await page.getByRole('button', { name: 'Turn off' }).click(); await done('Earnings stay with your deposit'); await page.getByRole('button', { name: 'Take out' }).click(); await dlg.getByLabel('Amount').fill('40'); await dlg.getByRole('button', { name: 'Take out $40.00' }).click(); await done('$40.00 is back in your wallet'); await page.getByRole('button', { name: 'Take out' }).click(); await look(page, 'c23-earn-out', false); await dlg.getByRole('button', { name: /^Use \$/ }).click(); await dlg.getByRole('button', { name: /^Take out \$/ }).click(); await done('All of it is back in your wallet'); await page.getByText('Let idle USDC pay for AI').waitFor(); ok('took some out, then all of it');

  // Practice trading.
  await page.goto(`${URL_}/app/trade`); await page.getByRole('button', { name: 'Test a plan on the past' }).click(); await dlg.getByLabel('Plan').selectOption('trend'); await dlg.getByRole('button', { name: 'Test it' }).click(); await dlg.getByText('Buying once and holding').waitFor(); await look(page, 'c24-backtest', false); await dlg.getByRole('button', { name: 'Close' }).click();
  await page.getByRole('button', { name: 'Open a desk' }).click(); await dlg.getByLabel('Agent').selectOption({ label: 'Coding' }); await look(page, 'c24-new-desk', false); await dlg.getByRole('button', { name: 'Start practicing' }).click(); await done('The desk is open'); await look(page, 'c24-desks');
  const trader = Rovix.fromEnv(agents.Coding); await trader.trade({ market: 'ETH', side: 'buy', usd: usd(500) }); await trader.trade({ market: 'NVDAc', side: 'buy', usd: usd(300) }); await trader.trade({ market: 'ETH', side: 'sell', usd: usd(100) });
  await page.getByRole('link', { name: 'Coding', exact: true }).click(); await page.getByRole('heading', { name: 'Holding' }).waitFor(); await look(page, 'c24-desk'); await page.getByRole('button', { name: 'Freeze' }).click(); await done('Frozen'); await trader.trade({ market: 'ETH', side: 'buy', usd: usd(5) }).then(() => fail('a frozen desk traded'), (e) => e.code === 'desk_frozen' ? ok('an agent practiced, and freezing stopped it') : fail(e.message));
  await page.getByRole('button', { name: 'Make public' }).click(); await done('Its page is public'); await page.goto(page.url().replace('/app/trade/', '/analytics/trade/')); await page.getByText('the money is pretend').waitFor(); await page.getByText('Worth now').waitFor(); await look(page, 'c24-public-desk');
  // The same agent moves on to real money: two confirmations, then it signs its own trades on Base.
  await c.write(d.admin, d.stock, TestStock.abi, 'mint', [d.pool, 10n ** 13n]); await page.goto(`${URL_}/app/trade`); await page.getByRole('button', { name: 'Open a desk' }).click(); await dlg.getByRole('radio', { name: 'Real money' }).click(); await dlg.getByLabel('Agent').selectOption({ label: 'Coding' }); await dlg.getByLabel('Money it can trade with').fill('99999999'); await dlg.getByText('The most you can use here').waitFor(); await dlg.getByLabel('Money it can trade with').fill('200'); await look(page, 'c25-real-open', false); await dlg.getByRole('button', { name: 'Open with $200.00' }).click(); await done('The desk is open'); await look(page, 'c25-desks');
  const r1 = await trader.trade({ market: 'NVDAc', side: 'buy', usd: usd(60) }); if (r1.practice || !r1.txHash) fail(`not a real trade: ${JSON.stringify(r1)}`); await trader.trade({ market: 'NVDAc', side: 'sell', usd: usd(15) }); await trader.trade({ market: 'NVDAc', side: 'buy', usd: usd(101) }).then(() => fail('a trade over the limit went through'), (e) => e.code === 'over_trade_limit' ? ok('an agent traded real money, and Base refused one over the limit') : fail(e.message));
  await page.getByRole('link', { name: 'Coding', exact: true }).click(); await page.getByRole('heading', { name: 'Holding' }).waitFor(); await look(page, 'c25-real-desk'); await page.getByRole('button', { name: 'Sell' }).click(); await dlg.getByLabel('How much').selectOption('50'); await look(page, 'c25-sell', false); await dlg.getByRole('button', { name: 'Sell' }).click(); await done('NVDAc sold');
  await page.getByRole('button', { name: 'Add', exact: true }).click(); await dlg.getByLabel('Amount').fill('25'); await dlg.getByRole('button', { name: 'Add $25.00' }).click(); await done('$25.00 added'); await page.getByRole('button', { name: 'Take out' }).click(); await dlg.getByLabel('Amount').fill('10'); await look(page, 'c25-take-out', false); await dlg.getByRole('button', { name: 'Take out $10.00' }).click(); await done('$10.00 is back in your wallet');
  await page.locator('tr', { hasText: 'a trade,' }).getByRole('button', { name: 'Change' }).click(); await dlg.getByLabel('One trade').fill('50'); await dlg.getByRole('button', { name: 'Save limits' }).click(); await done('Limits updated'); await page.getByText('$50.00 a trade').waitFor(); await page.getByRole('button', { name: 'Close desk' }).click(); await look(page, 'c25-close', false); await dlg.getByRole('button', { name: 'Close desk' }).click(); await page.waitForURL(/\/app\/trade$/); await page.getByRole('button', { name: 'Open a desk' }).waitFor(); if (await page.getByRole('link', { name: 'Coding', exact: true }).count()) fail('a closed desk is still listed'); else ok('added, sold, took out, changed limits and closed a real desk');
  console.log('Phone and tablet'); const state = await page.context().storageState();
  for (const [name, w, h] of [['phone', 390, 844], ['small', 320, 640], ['tablet', 820, 1180], ['landscape', 844, 390]] as const) {
    const p = await context(owner, { width: w, height: h }); await p.context().addCookies(state.cookies);
    for (const v of ['', 'agents', 'payments', 'money', 'credits', 'settings', 'trade']) { await p.goto(`${URL_}/app/${v}`); await p.locator('.con-main h1').first().waitFor(); await p.waitForTimeout(600); await look(p, `${name}-app-${v || 'overview'}`); }
    if (w < 900) { await p.goto(`${URL_}/app`); const nav = p.getByRole('navigation', { name: 'Console' }); await nav.getByRole('link', { name: 'Money' }).click(); await p.getByRole('heading', { name: 'Money', exact: true }).waitFor(); if (await nav.getByRole('link').count() !== 4) fail('the tab bar is not four tabs'); await p.getByRole('button', { name: 'Menu' }).click(); await look(p, `${name}-app-menu`, false); await p.getByRole('dialog').getByRole('link', { name: 'Settings' }).click(); await p.getByRole('heading', { name: 'Settings' }).waitFor(); await p.goto(`${URL_}/app/agents`); await p.getByRole('button', { name: 'Add an agent' }).click(); await p.getByRole('dialog', { name: 'Add an agent' }).getByLabel('Name').fill('X'); await p.getByText('Change its limits').click(); await look(p, `${name}-app-limits`, false); }
    await p.context().close();
  }
  console.log('Website'); const links = new Set<string>();
  for (const [name, w, h] of [['desktop', 1440, 900], ['wide', 1920, 1080], ['tablet', 820, 1180], ['phone', 390, 844], ['small', 320, 640], ['landscape', 844, 390]] as const) {
    const p = await context(null, { width: w, height: h });
    if (w < 900) { await p.goto(`${URL_}/`); await p.getByRole('button', { name: 'Menu' }).focus(); await p.keyboard.press('Enter'); if (await p.locator('dialog[open] :focus-visible').count()) fail('something in the menu is outlined before anyone chose it'); await p.keyboard.press('Tab'); if (await p.locator('dialog[open] :focus-visible').count() !== 1) fail('the keyboard outline is missing in the menu'); await p.keyboard.press('Escape'); await p.getByRole('button', { name: 'Menu' }).click(); await look(p, `${name}-menu`, false); await p.getByRole('dialog').getByRole('link', { name: 'Docs' }).click(); await p.getByRole('heading', { name: 'Documentation' }).waitFor(); if (await p.getByRole('dialog').count()) fail('the menu stayed open'); await p.getByRole('button', { name: 'Menu' }).click(); await p.getByRole('dialog').getByRole('link', { name: 'Open account' }).click(); await p.getByRole('heading', { name: 'Open your account' }).waitFor(); }
    for (const v of ['', 'product', 'developers', 'analytics', 'token', 'docs', 'docs/api', 'docs/models', 'docs/stocks', 'docs/record', 'docs/earn', 'docs/trade', 'docs/mcp', 'docs/status', 'docs/getting-started', 'legal/terms', 'legal/privacy', 'nowhere']) { await p.goto(`${URL_}/${v}`); await p.waitForTimeout(v ? 250 : 2300); if (!v) await p.screenshot({ path: `${OUT}/${name}-first-view.png` }); await look(p, `${name}-${v.replace('/', '-') || 'home'}`); if (name === 'desktop') for (const h of await p.locator('a[href]').evaluateAll((a) => a.map((x) => (x as HTMLAnchorElement).href))) links.add(h.split('#')[0]); }
    await p.context().close();
  }
  for (const l of links) if (l.startsWith(URL_) && !l.endsWith('/nowhere')) { const r = await fetch(l); if (!r.ok) fail(`broken link ${l} (${r.status})`); } ok(`${[...links].filter((l) => l.startsWith(URL_)).length} internal links work`);
  console.log('external links:', [...links].filter((l) => !l.startsWith(URL_)).join(' '));
} catch (e) { fail(`stopped: ${(e as Error).message}`); for (const x of browser.contexts()) for (const p of x.pages()) await p.screenshot({ path: `${OUT}/stopped-${problems.length}.png` }).catch(() => {}); }
await finish(); console.log(problems.length ? `\n${problems.length} problems\n${[...new Set(problems)].join('\n')}` : '\nEverything passed'); process.exit(problems.length ? 1 : 0);
