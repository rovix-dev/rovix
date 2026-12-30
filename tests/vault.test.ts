import { createServer, type Server } from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { getAddress, toHex, zeroAddress, type Address } from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { Rovix, RovixProvider, verifyReceipt } from '@rovix/sdk';
import { RovixSharesAbi as H, RovixVaultAbi as K } from '../contracts/abi';
import { RovixSharesBytecode } from '../contracts/abi/bytecode';
import { startChain, deployProtocol, openAccount, user, usd, type Chain, type Deployment, RovixAccountAbi as A, TestFeed, TestPool, TestStock, TestUSDC } from './chain';
import { handle } from '@/server/api';
import { openai } from '@/server/openai';
import { runJobs } from '@/server/jobs';
import { closeDb, db } from '@/server/db';
import { resetEnv } from '@/server/env';
import { resetChain } from '@/server/chain';
import { forgetModels } from '@/server/models';
import { chargeStocks, sellStockFees } from '@/server/payments';
import { forgetShares } from '@/server/shares';
import { forgetStocks } from '@/server/stocks';

/** Paying with stock from end to end: an owner, a vault, an agent, a seller and Rovix in between. One share is $150. */
let c: Chain, d: Deployment, hub: Address, account: Address, vault: Address, agent: Rovix, key = '', session = '', sellerSession = '', provider: RovixProvider, service = '', model: Server;
const owner = user(2), seller = user(6), origin = 'http://rovix.test', agentKey = generatePrivateKey(), agentAddr = privateKeyToAccount(agentKey).address, UNIT = 10n ** 8n;
const api: typeof fetch = async (i, init) => handle(new Request(i as any, init));
const call = async (method: string, path: string, body?: unknown, who = session, headers: Record<string, string> = {}) => { const res = await handle(new Request(`${origin}/api/v1${path}`, { method, body: body === undefined ? undefined : JSON.stringify(body), headers: { host: 'rovix.test', cookie: `rovix_session=${who}`, ...headers } })); return { status: res.status, body: (await res.json().catch(() => null)) as any, res }; };
const own = async (fn: string, args: unknown[], at: Address = account, abi: any = A) => { const r = await c.write(owner, at, abi, fn, args); await call('POST', '/account/sync', { txHash: r.transactionHash }); };
const held = (a: Address, t = d.stock) => c.read<bigint>(t, TestStock.abi, 'balanceOf', [a]), cash = (a: Address) => held(a, d.usdc);
const limits = (a: number, b: number, m: number, ai = 0, only = false) => ({ perPayment: usd(a), daily: usd(b), monthly: usd(m), approvedPayeesOnly: only, modelsDaily: usd(ai) });
const code = async (p: Promise<any>) => { try { await p; return 'ok'; } catch (e: any) { return e.code ?? e.message; } };
const signIn = async (w: typeof owner) => { const s = (await call('POST', '/auth/start', { address: w.address }, '')).body.message, f = await call('POST', '/auth/finish', { message: s, signature: await w.signMessage({ message: s }) }, ''); return /rovix_session=([^;]+)/.exec(f.res.headers.get('set-cookie')!)![1]; };
const honest = async () => { await (await db()).query('update accounts set reconciled_at = null'); await (await db()).query('delete from rate_limits'); return (await call('POST', '/account/sync', {})).body.reconciled; };

beforeAll(async () => {
  model = createServer((req, res) => { let t = ''; req.on('data', (x) => (t += x)); req.on('end', () => { if (req.url === '/models') { res.end(JSON.stringify({ data: [{ id: 'good/two', name: 'two', context_length: 128000, pricing: { prompt: '0.0002', completion: '0.001' }, supported_parameters: ['tools'], architecture: { input_modalities: ['text'], output_modalities: ['text'] } }] })); return; } res.end(JSON.stringify({ id: 'x', object: 'chat.completion', model: 'good/two', choices: [{ index: 0, message: { role: 'assistant', content: 'Hello' }, finish_reason: 'stop' }], usage: { prompt_tokens: 1000, completion_tokens: 500 } })); }); });
  const port = await new Promise<number>((ok) => model.listen(0, () => ok((model.address() as any).port)));
  c = await startChain(); d = await deployProtocol(c); hub = await c.deploy(d.admin, H, RovixSharesBytecode, [d.protocol, [{ token: d.stock, pool: d.pool, feed: d.feed }]]);
  Object.assign(process.env, { NEXT_PUBLIC_ROVIX_CHAIN: '31337', NEXT_PUBLIC_ROVIX_PROTOCOL: d.protocol, ROVIX_LOCAL_SHARES: hub, ROVIX_RPC_URL: c.rpcUrl, ROVIX_OPERATOR_KEY: toHex(d.operator.getHdKey().privateKey!), DATABASE_URL: process.env.TEST_DATABASE_URL ?? 'memory:', ROVIX_MODELS_URL: `http://127.0.0.1:${port}`, ROVIX_MODELS_KEY: 'k', ROVIX_AI_TRUST: '20000000' });
  resetEnv(); resetChain(); forgetStocks(); forgetShares(); forgetModels();
  session = await signIn(owner); account = await openAccount(c, d, owner, usd(100)); await own('createAgent', [agentAddr, limits(20, 60, 200, 20), 0n, []]); // No USDC for the agent at all.
  agent = new Rovix({ account, agentId: 1, privateKey: agentKey, apiUrl: origin, fetch: api });
  sellerSession = await signIn(seller); await call('PUT', '/provider', { name: 'Data shop', payout: seller.address }, sellerSession);
  service = (await call('POST', '/provider/services', { name: 'Quotes', category: 'data', pricing: 'metered', unitPrice: '10000', unit: 'row', acceptsCredits: false, stocks: ['*'] }, sellerSession)).body.service.id;
  provider = new RovixProvider({ apiKey: (await call('POST', '/api-keys', { name: 'server', scopes: ['provider'] }, sellerSession)).body.secret, serviceId: service, apiUrl: origin, fetch: api });
});
afterAll(async () => { await closeDb(); c?.stop(); model?.close(); for (const k of ['ROVIX_MODELS_URL', 'ROVIX_MODELS_KEY', 'ROVIX_AI_TRUST', 'ROVIX_LOCAL_SHARES']) delete process.env[k]; });

describe('setting up', () => {
  it('knows the vault’s address first, shows what is in it, and says when there is nothing to pay with', async () => {
    const s = (await call('GET', '/stocks')).body; vault = s.vault; expect(s).toMatchObject({ opened: false, holdings: [], budgets: [] }); expect(s.listed[0].symbol).toBe('NVDAc');
    expect(await code(agent.pay({ payee: seller.address, amount: usd(1) }, { rail: 'stock' }))).toMatch(/no_stock/);
    await c.write(d.admin, d.stock, TestStock.abi, 'mint', [vault, 2n * UNIT]); expect((await call('GET', '/stocks')).body.holdings[0]).toMatchObject({ symbol: 'NVDAc', units: '200000000', value: '300000000' });
    await own('openWith', [account, 1n, [d.stock], [UNIT]], hub, H); const now = (await call('GET', '/stocks')).body; expect(now.opened).toBe(true); expect(now.budgets).toEqual([{ agentId: expect.any(String), token: getAddress(d.stock), units: '100000000' }]);
    expect((await agent.status()).stock.symbol).toBe('NVDAc');
  });
  it('points out a stock that was sent to the account instead', async () => { await c.write(d.admin, d.stock, TestStock.abi, 'mint', [account, UNIT / 10n]); expect((await call('GET', '/stocks')).body.inAccount[0].units).toBe('10000000'); await own('withdrawToken', [d.stock, vault, UNIT / 10n]); expect((await call('GET', '/stocks')).body.inAccount).toEqual([]); });
  it('is not shown or usable where stocks are not offered', async () => {
    expect((await call('GET', '/stocks', undefined, session, { 'x-vercel-ip-country': 'US' })).status).toBe(451); expect((await call('PUT', `/provider/services/${service}`, { name: 'Quotes', category: 'data', pricing: 'metered', unitPrice: '10000', unit: 'row', acceptsCredits: false, stocks: ['*'] }, sellerSession, { 'x-vercel-ip-country': 'US' })).status).toBe(451);
    await (await db()).query('update developers set stocks = false where wallet = $1', [owner.address.toLowerCase()]); expect(await code(agent.pay({ payee: seller.address, amount: usd(1) }, { rail: 'stock' }))).toBe('stocks_not_offered'); await (await db()).query('update developers set stocks = true');
  });
});

describe('a service that takes the stock', () => {
  const shop = (deliver = () => {}) => { const app = provider.protect(async (_req, r) => { deliver(); return Response.json({ got: r.amount }); }, (req) => ({ quantity: Number(new URL(req.url).searchParams.get('n')) })); return (async (i: any, init: any) => { const req = new Request(i, init); return req.url.startsWith('http://shop') ? app(req) : handle(req); }) as typeof fetch; };
  it('prices the call in dollars, gets shares, and the agent spends no gas and no USDC', async () => {
    let n = 0; const a = new Rovix({ account, agentId: 1, privateKey: agentKey, apiUrl: origin, fetch: shop(() => n++) }), first = await shop()('http://shop.test/q?n=30'), need = JSON.parse(atob(first.headers.get('payment-required')!)); expect(need.accepts[0].extra).toMatchObject({ rails: ['account', 'stock'], stocks: ['NVDAc'] }); expect(need.accepts[0].amount).toBe('300000');
    const was = await held(seller.address), r = await a.fetch('http://shop.test/q?n=30', {}, { maxTotal: usd(0.31) }); expect(r.status).toBe(200); expect(await r.json()).toEqual({ got: '300000' }); expect(n).toBe(1);
    expect((await held(seller.address)) - was).toBe(200_000n); expect(await cash(seller.address)).toBe(0n); expect(await c.pub.getBalance({ address: agentAddr })).toBe(0n);
    const [p] = (await call('GET', '/payments')).body.payments; expect(p).toMatchObject({ rail: 'stock', status: 'settled', amount: '300000', stock: { inStock: true, spent: '203000' } });
  });
  it('honours the order the agent asks for, the cap for one call, and a request to be paid in USDC', async () => {
    const id = async (q: number) => ({ requestId: (await provider.createRequest({ quantity: q })).id as string }); expect(await code(agent.pay(await id(100), { stocks: ['NVDAc'], maxTotal: usd(0.5) }))).toBe('over_max_total'); expect(await code(agent.pay(await id(100), { stocks: ['TSLAc'] }))).toBe('unknown_stock');
    const was = await cash(seller.address), p = await agent.pay(await id(100), { inStock: false }); expect(p.stock?.inStock).toBe(false); expect((await cash(seller.address)) - was).toBe(usd(1)); expect(await verifyReceipt(p.receipt, (await call('GET', '/health')).body.receiptSigner)).toBe(true); expect(p.receipt.rail).toBe('stock');
  });
  it('sells tools on an MCP server the same way', async () => {
    let ran = 0; const tool = provider.tool('lookup', async (x: { q: string }) => { ran++; return { content: [{ type: 'text', text: `found ${x.q}` }] }; }, () => ({ quantity: 10 })), client = { callTool: async (p: any) => tool(p.arguments, { _meta: p._meta }) };
    const refused = await client.callTool({ name: 'lookup', arguments: { q: 'x' } }); expect(refused.isError).toBe(true); expect(JSON.parse(refused.content[0].text)).toEqual(refused.structuredContent); expect(ran).toBe(0);
    const out: any = await agent.callTool(client, { name: 'lookup', arguments: { q: 'NVDA' } }, { stocks: ['NVDAc'], maxTotal: usd(0.2) }); expect(out.content[0].text).toBe('found NVDA'); expect(out._meta['x402/payment-response'].success).toBe(true); expect(ran).toBe(1);
    const used = await (await db()).query('select r.id from receipts r order by created_at desc limit 1'); expect((await tool({ q: 'x' }, { _meta: { 'x402/payment': { payload: { receiptId: used[0].id } } } })).isError).toBe(true); expect(ran).toBe(1);
  });
});

describe('everyone else', () => {
  it('gets USDC, and is never sent a stock they did not ask for', async () => {
    const shop = user(9).address, p = await agent.pay({ payee: shop, amount: usd(2) }); expect(p.stock).toMatchObject({ symbol: 'NVDAc', inStock: false }); expect([await cash(shop), await held(shop)]).toEqual([usd(2), 0n]);
    expect(await code(agent.pay({ payee: shop, amount: usd(2) }, { inStock: true }))).toBe('stock_not_accepted'); expect((await agent.pay({ payee: shop, amount: usd(0.1) })).stock?.inStock).toBe(false); expect(await code(agent.pay({ payee: shop, amount: usd(0.04) }, { rail: 'stock' }))).toBe('below_minimum');
  });
});

describe('standard x402 services, from the agent’s own wallet', () => {
  const shop = user(11).address;
  // As a real one does it: the payment goes to Base first, and the answer names the transaction.
  const world = (names = true): typeof fetch => async (i, init) => {
    const req = new Request(i as any, init); if (!req.url.startsWith('http://x402')) return handle(req); const need = { x402Version: 2, resource: { url: req.url }, accepts: [{ scheme: 'exact', network: 'eip155:31337', amount: '10000', asset: d.usdc, payTo: shop, maxTimeoutSeconds: 60, extra: { name: 'USDC', version: '2' } }] }, h = req.headers.get('payment-signature');
    if (!h) return new Response('{}', { status: 402, headers: { 'payment-required': btoa(JSON.stringify(need)) } }); const { payload: { authorization: z, signature } } = JSON.parse(atob(h)), t = await c.write(user(12), d.usdc, TestUSDC.abi, 'transferWithAuthorization', [z.from, z.to, BigInt(z.value), BigInt(z.validAfter), BigInt(z.validBefore), z.nonce, signature]); return Response.json({ ok: true }, { headers: names ? { 'payment-response': btoa(JSON.stringify({ success: true, transaction: t.transactionHash })) } : {} });
  };
  const paying = (names = true) => new Rovix({ account, agentId: 1, privateKey: agentKey, apiUrl: origin, fetch: world(names) }), list = async () => (await call('GET', '/payments')).body.payments as any[];

  it('sells ten cents of a stock for a one cent call, once for many calls, and shows who was paid', async () => {
    const a = paying(), was = (await list()).length, paid: any[] = []; for (let i = 0; i < 4; i++) expect((await a.fetch(`http://x402.test/v?secret=${i}`, {}, { allowExact: true, maxTotal: 20_000n, onPaid: (p) => paid.push(p) })).status).toBe(200);
    expect(await cash(agentAddr)).toBe(usd(0.06)); expect(await cash(shop)).toBe(usd(0.04)); expect(BigInt((await agent.status()).ownBalance)).toBe(usd(0.06));
    expect(paid[0]).toMatchObject({ amount: '10000', payee: getAddress(shop), left: '90000', topUp: { amount: '100000', stock: { symbol: 'NVDAc' } } }); expect(paid[3]).toMatchObject({ topUp: null, left: '60000' }); for (const p of paid) expect(p.receiptId).toMatch(/^rct_/);
    const all = await list(), own = all.filter((p) => p.rail === 'own'), top = all.find((p) => p.topUp); expect(all.length).toBe(was + 5); expect(own).toHaveLength(4); expect(own[0]).toMatchObject({ payee: getAddress(shop), payeeName: 'x402.test', url: 'http://x402.test/v', amount: '10000', fee: '0' }); expect(top.payee).toBe(agentAddr); // The query string stays with the agent.
    const signer = (await call('GET', '/health')).body.receiptSigner, r = (await call('GET', `/receipts/${paid[0].receiptId}`)).body; expect(await verifyReceipt(r.receipt, signer)).toBe(true); expect(r).toMatchObject({ seller: 'http://x402.test/v', topUp: false, receipt: { rail: 'x402', payee: getAddress(shop), amount: '10000' } }); expect((await call('GET', `/receipts/${top.receiptId}`)).body).toMatchObject({ topUp: true, seller: null });
    expect(((await agent.payments()) as any[]).filter((p) => p.payeeName === 'x402.test')).toHaveLength(4);
  });
  it('finds a payment nobody told it about, and a name that came without a transaction', async () => {
    await paying(false).fetch('http://x402.test/quiet', {}, { allowExact: true }); expect((await list()).filter((p) => p.rail === 'own')).toHaveLength(4); expect((await runJobs()).purchases).toBe(1); expect((await list()).find((p) => p.url === 'http://x402.test/quiet')).toMatchObject({ rail: 'own', payeeName: 'x402.test' });
    // Found late, its receipt still says when it was paid.
    const quiet = (await list()).find((p) => p.url === 'http://x402.test/quiet'); await (await db()).query("update purchases set created_at = created_at - interval '33 minutes' where id = $1", [quiet.id]); const r = (await call('GET', `/receipts/${quiet.receiptId}`)).body; expect(Date.parse(r.paidAt)).toBe(Date.parse(quiet.createdAt) - 33 * 60_000); expect(r.receipt.issuedAt * 1000 - Date.parse(r.paidAt)).toBeGreaterThan(30 * 60_000);
    // A name for something that never happened stays out of the list.
    const said = await (agent as any).call('POST', '/agent/purchases', { payee: user(14).address, amount: '777', url: 'http://made.up/x' }); expect(said.purchase).toBe(null); await runJobs(); expect((await list()).some((p) => p.payeeName === 'made.up')).toBe(false);
  });
  it('sends change back to the account, once, and to nowhere else', async () => {
    const was = await cash(account), left = await cash(agentAddr), r = await agent.returnChange(); expect(r).toMatchObject({ returned: left.toString(), status: 'settled' }); expect(await cash(agentAddr)).toBe(0n); expect((await cash(account)) - was).toBe(left); expect(await honest()).toBe(true);
    expect((await call('GET', '/account/money?type=deposit')).body.entries[0]).toMatchObject({ amount: left.toString(), counterparty: agentAddr.toLowerCase() }); expect(await code(agent.returnChange())).toBe('no_change'); await runJobs(); expect((await list()).filter((p) => p.rail === 'own')).toHaveLength(5); // Change is not a purchase.
    const { usdc } = await (agent as any).call('GET', '/agent/change'), z = { from: agentAddr, to: owner.address, value: 10_000n, validAfter: 0n, validBefore: 9_999_999_999n, nonce: toHex(7, { size: 32 }) }; await c.write(d.admin, d.usdc, TestUSDC.abi, 'mint', [agentAddr, 10_000n]);
    const signature = await privateKeyToAccount(agentKey).signTypedData({ domain: { name: usdc.name, version: usdc.version, chainId: 31337, verifyingContract: usdc.address }, types: { TransferWithAuthorization: ['from:address', 'to:address', 'value:uint256', 'validAfter:uint256', 'validBefore:uint256', 'nonce:bytes32'].map((x) => ({ name: x.split(':')[0], type: x.split(':')[1] })) }, primaryType: 'TransferWithAuthorization', message: z });
    expect(await code((agent as any).call('POST', '/agent/change', { value: '10000', validAfter: '0', validBefore: '9999999999', nonce: z.nonce, signature }))).toBe('change_refused'); expect(await cash(agentAddr)).toBe(10_000n); await agent.returnChange();
  });
  it('fits inside small limits, and gives the numbers when it cannot', async () => {
    const a = paying(), spent = BigInt((await agent.status()).spentToday); await own('setLimits', [1n, limits(0.05, 60, 200, 20)]);
    let p: any; expect((await a.fetch('http://x402.test/v', {}, { allowExact: true, onPaid: (x) => { p = x; } })).status).toBe(200); expect(BigInt(p.topUp.amount) + BigInt(p.topUp.fee) <= usd(0.05)).toBe(true); expect(BigInt(p.topUp.amount) > usd(0.049)).toBe(true); expect(BigInt((await agent.status()).spentToday) - spent <= usd(0.05)).toBe(true);
    await agent.returnChange(); await own('setLimits', [1n, limits(0.005, 60, 200, 20)]); const e: any = await a.fetch('http://x402.test/v', {}, { allowExact: true }).catch((x) => x); expect(e.code).toBe('over_payment_limit'); expect(e.message).toBe('This is $0.01015 with the fee. The agent may spend up to $0.005 in one payment.');
    await own('setLimits', [1n, limits(20, 60, 200, 20)]); expect(await honest()).toBe(true);
  });
  it('goes back to larger sales after thirty small ones in a day', async () => {
    const q = (await db()).query; expect(BigInt((await agent.status()).minimumSale)).toBe(usd(0.1)); const [{ id }] = await q("select id from payments where payee = signer order by created_at desc limit 1"); await q("insert into payments (id, rail, account, agent_id, signer, payee, amount, fee, max_fee, ref, signature, status, in_stock) select 'pay_small' || n, rail, account, agent_id, signer, payee, 1, 0, 0, ref, signature, 'settled', false from payments, generate_series(1, 30) n where id = $1", [id]);
    expect(BigInt((await agent.status()).minimumSale)).toBe(usd(0.5)); expect(await code(agent.pay({ payee: user(9).address, amount: usd(0.2) }, { rail: 'stock' }))).toBe('below_minimum'); await q("delete from payments where id like 'pay_small%'");
  });
});

describe('one set of limits', () => {
  it('counts stock and USDC together, and refuses what the owner did not allow', async () => {
    const spent = BigInt((await agent.status()).spentToday); await own('setLimits', [1n, limits(20, Number(spent) / 1e6 + 3, 200, 20)]); expect(await code(agent.pay({ payee: user(9).address, amount: usd(4) }))).toMatch(/over_daily_budget|insufficient/); expect(await code(agent.pay({ payee: user(9).address, amount: usd(4) }, { rail: 'stock' }))).toBe('over_daily_budget');
    await own('setLimits', [1n, limits(20, 60, 200, 20, true)]); expect(await code(agent.pay({ payee: user(9).address, amount: usd(1) }, { rail: 'stock' }))).toBe('payee_not_approved'); await own('setLimits', [1n, limits(20, 60, 200, 20)]);
    await own('setBudgets', [1n, [d.stock], [1_000_000n]], vault, K); expect(await code(agent.pay({ payee: user(9).address, amount: usd(5) }, { rail: 'stock' }))).toBe('insufficient_funds'); await own('setBudgets', [1n, [d.stock], [UNIT]], vault, K);
    await own('suspendAgent', [1n]); expect(await code(agent.pay({ payee: user(9).address, amount: usd(1) }, { rail: 'stock' }))).toBe('agent_suspended'); await own('resumeAgent', [1n]);
  });
  it('fails cleanly when the price goes wrong, and says why', async () => {
    await c.write(d.admin, d.pool, TestPool.abi, 'set', [100n * UNIT, false]); expect(await code(agent.pay({ payee: user(9).address, amount: usd(1) }, { rail: 'stock' }))).toBe('price_too_far'); await c.write(d.admin, d.pool, TestPool.abi, 'set', [150n * UNIT, false]);
    const t = (await c.pub.getBlock()).timestamp; await c.write(d.admin, d.feed, TestFeed.abi, 'set', [150n * UNIT, t - 5n * 86_400n]); expect(await code(agent.pay({ payee: user(9).address, amount: usd(1) }, { stocks: ['NVDAc'] }))).toBe('stock_price_old'); await c.write(d.admin, d.feed, TestFeed.abi, 'set', [150n * UNIT, t]);
    expect(await honest()).toBe(true);
  });
  it('a payment sent past Rovix is recorded all the same', async () => {
    const t = (await c.pub.getBlock()).timestamp, m = { agentId: 1n, payee: user(13).address, amount: usd(1), maxFee: usd(0.015), nonce: 4242n, deadline: t + 600n, ref: toHex(0, { size: 32 }), stock: d.stock, maxIn: UNIT, inStock: true } as const, { sharePaymentTypedData } = await import('@rovix/sdk');
    const r = await c.write(user(3), vault, K, 'pay', [m, 0n, await privateKeyToAccount(agentKey).signTypedData(sharePaymentTypedData(31337, vault, m))]); await call('POST', '/account/sync', { txHash: r.transactionHash }); const [p] = (await call('GET', '/payments')).body.payments; expect(p).toMatchObject({ direct: true, rail: 'stock', amount: '1000000', stock: { inStock: true } }); expect(p.receiptId).toBeTruthy();
  });
});

describe('AI from a stock', () => {
  const ai = () => openai(new Request(`${origin}/v1/chat/completions`, { method: 'POST', headers: { authorization: `Bearer ${key}` }, body: JSON.stringify({ model: 'good/two', max_tokens: 900, messages: [{ role: 'user', content: 'Hi' }] }) }));
  it('answers with no USDC, and sells just enough for it later', async () => {
    key = (await call('POST', `/agents/${(await call('GET', '/agents')).body.agents[0].id}/ai-key`, {})).body.key; expect(BigInt((await call('GET', '/agents')).body.agents[0].available)).toBe(0n);
    const was = await held(vault), rev = await cash(d.revenue), today = BigInt((await agent.status()).spentToday); for (let i = 0; i < 2; i++) expect((await ai()).status).toBe(200); expect(BigInt((await agent.status()).spentToday) - today).toBe(1_512_000n); // (0.2 + 0.5) twice, plus 8%.
    expect(await chargeStocks()).toBe(1); expect((await cash(d.revenue)) - rev).toBe(1_512_000n); expect(was - (await held(vault))).toBe(1_008_000n); expect(BigInt((await agent.status()).spentToday) - today).toBe(1_512_000n); expect(await chargeStocks()).toBe(0);
    const calls = (await call('GET', '/ai/calls')).body.calls; expect(calls[0]).toMatchObject({ fromStock: true, status: 'done' }); expect(await honest()).toBe(true);
  });
  it('is closed, not chased, when the owner has taken the stock out', async () => {
    expect((await ai()).status).toBe(200); await own('withdraw', [d.stock, owner.address, await held(vault)], vault, K); expect(await code(agent.pay({ payee: user(9).address, amount: usd(1) }, { rail: 'stock' }))).toMatch(/no_stock|insufficient_funds/);
    expect(await chargeStocks(true)).toBe(0); expect((await call('GET', '/ai/calls')).body.calls[0].collected).toBe(false);
  });
});

it('fees taken in stock are sold, the books still match, and every job passes', async () => {
  await c.write(d.admin, d.stock, TestStock.abi, 'mint', [hub, UNIT / 50n]); const was = await cash(d.revenue); expect(await sellStockFees()).toBe(1); expect((await cash(d.revenue)) > was + usd(3)).toBe(true); expect(await held(hub)).toBe(0n);
  await call('POST', '/account/sync', {}); const [{ l }] = await (await db()).query("select coalesce(sum(balance), 0)::text as l from ledger_accounts where id = 'revenue'"); expect(BigInt(l)).toBe(await cash(d.revenue));
  const jobs = await runJobs(); expect(Object.entries(jobs).filter(([, v]) => v === 'failed')).toEqual([]); expect((await call('GET', '/record')).body.payments.fromStocks).toBeGreaterThan(3); void zeroAddress;
}, 60_000);
