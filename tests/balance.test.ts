import { execFileSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { getAddress, toHex, type Address } from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { Rovix, receiptLeaf, verifyProof, verifyReceipt } from '@rovix/sdk';
import { startChain, deployProtocol, openAccount, user, usd, type Chain, type Deployment, RovixAccountAbi as A, TestFeed, TestPool, TestStock, TestUSDC } from './chain';
import { handle } from '@/server/api';
import { openai } from '@/server/openai';
import { runJobs } from '@/server/jobs';
import { chargeModels } from '@/server/payments';
import { closeDb, db } from '@/server/db';
import { resetEnv } from '@/server/env';
import { resetChain } from '@/server/chain';
import { closeLost, forgetModels, quietly } from '@/server/models';
import { FEATHERLESS } from '@/lib/featherless';
import { forgetStocks } from '@/server/stocks';

// One balance for everything an agent does: AI models through a stand-in model service, and
// bills paid from a stock through a stand-in pool, against a real local chain.
let c: Chain, d: Deployment, account: Address, session = '', agent: Rovix, key = '', model: Server, seen: any[] = [], answer: any = {};
const owner = user(2), origin = 'http://rovix.test', agentKey = generatePrivateKey(), UNIT = 10n ** 8n;
const api: typeof fetch = async (input, init) => handle(new Request(input as any, init));
const call = async (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) => { const res = await handle(new Request(`${origin}/api/v1${path}`, { method, body: body === undefined ? undefined : JSON.stringify(body), headers: { host: 'rovix.test', cookie: `rovix_session=${session}`, ...headers } })); return { status: res.status, body: (await res.json().catch(() => null)) as any, res }; };
const own = async (fn: string, args: unknown[]) => { const r = await c.write(owner, account, A, fn, args); expect((await call('POST', '/account/sync', { txHash: r.transactionHash })).status).toBe(200); };
const ai = (body: any, k = key) => openai(new Request(`${origin}/v1/chat/completions`, { method: 'POST', headers: { authorization: `Bearer ${k}` }, body: JSON.stringify({ messages: [{ role: 'user', content: 'Hi there' }], ...body }) }));
const limits = (a: number, b: number, m: number, models = true) => ({ perPayment: usd(a), daily: usd(b), monthly: usd(m), approvedPayeesOnly: false, modelsDaily: models ? usd(b) : 0n });
const me = async () => (await call('GET', '/agents')).body.agents[0];
const honest = async () => { await (await db()).query('update accounts set reconciled_at = null'); await (await db()).query('delete from rate_limits'); return (await call('POST', '/account/sync', {})).body.reconciled; };
const bal = (a: Address) => c.read<bigint>(d.usdc, TestUSDC.abi, 'balanceOf', [a]), shares = (a: Address) => c.read<bigint>(d.stock, TestStock.abi, 'balanceOf', [a]);
const code = async (p: Promise<any>) => { try { const r = await p; return r instanceof Response ? ((await r.json()) as any).error?.code ?? 'ok' : 'ok'; } catch (e: any) { return e.code ?? e.message; } };

beforeAll(async () => {
  model = createServer((req, res) => {
    let t = ''; req.on('data', (x) => (t += x)); req.on('end', () => {
      if (req.url === '/models') { res.end(JSON.stringify({ data: [['cheap/one', 30, 0.1, 0.4], ['good/two', 60, 2, 10], ['best/three', 70, 10, 50]].map(([id, s, i, o]: any) => ({ id, name: id, context_length: 128000, pricing: { prompt: String(i / 1e6), completion: String(o / 1e6) }, supported_parameters: ['tools', 'response_format'], architecture: { input_modalities: ['text'], output_modalities: ['text'] }, benchmarks: { artificial_analysis: { intelligence_index: s } } })) })); return; }
      const b = JSON.parse(t); seen.push({ ...b, auth: req.headers.authorization });
      if (answer.busy?.includes(b.model)) { res.statusCode = 503; res.end('{}'); return; }
      if (answer.status) { res.statusCode = answer.status; res.end(JSON.stringify({ error: { message: answer.message ?? 'no' } })); return; }
      if (answer.quiet) { const usage = { prompt_tokens: answer.in ?? 40, completion_tokens: 5 }, thought = { role: 'assistant', content: answer.says ?? '', reasoning_content: 'Hmm, the user' }; if (b.stream) { res.setHeader('content-type', 'text/event-stream'); res.end(`data: ${JSON.stringify({ choices: [{ delta: { reasoning_content: 'Hmm' } }] })}\n\ndata: ${JSON.stringify({ choices: [], usage })}\n\ndata: [DONE]\n\n`); return; } res.end(JSON.stringify({ choices: [{ index: 0, message: thought, finish_reason: 'length' }], usage })); return; }
      const usage = { prompt_tokens: 1000, completion_tokens: answer.out ?? 500, ...(answer.cost ? { cost: answer.cost } : {}) };
      if (b.stream) { res.setHeader('content-type', 'text/event-stream'); res.write('data: {"choices":[{"delta":{"content":"Hel'); res.write('lo"}}]}\n\n'); if (answer.hang) return; res.end(`data: ${JSON.stringify({ choices: [], usage })}\n\ndata: [DONE]\n\n`); return; }
      res.end(JSON.stringify({ id: 'x', object: 'chat.completion', model: b.model, choices: [{ index: 0, message: { role: 'assistant', content: 'Hello' }, finish_reason: 'stop' }], usage }));
    });
  });
  const port = await new Promise<number>((ok) => model.listen(0, () => ok((model.address() as any).port)));
  c = await startChain(); d = await deployProtocol(c);
  Object.assign(process.env, { NEXT_PUBLIC_ROVIX_CHAIN: '31337', NEXT_PUBLIC_ROVIX_PROTOCOL: d.protocol, ROVIX_RPC_URL: c.rpcUrl, ROVIX_OPERATOR_KEY: toHex(d.operator.getHdKey().privateKey!), DATABASE_URL: process.env.TEST_DATABASE_URL ?? 'memory:' });
  resetEnv(); resetChain(); forgetStocks();
  const s = (await call('POST', '/auth/start', { address: owner.address })).body.message, f = await call('POST', '/auth/finish', { message: s, signature: await owner.signMessage({ message: s }) }); session = /rovix_session=([^;]+)/.exec(f.res.headers.get('set-cookie')!)![1];
  account = await openAccount(c, d, owner, usd(100));
  await own('createAgent', [privateKeyToAccount(agentKey).address, limits(5, 20, 100, false), usd(50), []]);
  agent = new Rovix({ account, agentId: 1, privateKey: agentKey, apiUrl: origin, fetch: api });
  void port; process.env.MODEL_PORT = String(port);
});
afterAll(async () => { await closeDb(); c?.stop(); model?.close(); for (const k of ['ROVIX_MODELS_URL', 'ROVIX_MODELS_KEY', 'ROVIX_AI_TRUST']) delete process.env[k]; });

describe('AI models from the same balance', () => {
  it('says so plainly while no model service is connected', async () => {
    key = (await call('POST', `/agents/${(await me()).id}/ai-key`, {})).body.key; expect(key).toMatch(/^rvx_ai_/);
    expect((await call('GET', '/session')).body.models).toBe(false); expect(await code(ai({}))).toBe('models_not_ready');
    Object.assign(process.env, { ROVIX_MODELS_URL: `http://127.0.0.1:${process.env.MODEL_PORT}`, ROVIX_MODELS_KEY: 'upstream-secret', ROVIX_AI_TRUST: '20000000' }); resetEnv(); forgetModels();
    expect((await call('GET', '/health')).body.models).toBe(3);
  });

  it('needs the owner to allow it on chain, and the right key', async () => {
    expect(await code(ai({}))).toBe('models_not_allowed'); expect(await code(ai({}, 'rvx_ai_' + 'x'.repeat(32)))).toBe('invalid_api_key');
    await own('setLimits', [1n, limits(5, 20, 100)]); expect((await me()).limits.models).toBe(true); expect(await code(ai({}))).toBe('ok');
    expect(seen.at(-1)).toMatchObject({ model: 'cheap/one', auth: 'Bearer upstream-secret' }); expect(JSON.stringify(seen.at(-1))).not.toContain(key);
  });

  it('charges what the call cost plus 8%, and gives back the rest of what was held', async () => {
    const before = await me(), r = await ai({ model: 'good/two', max_tokens: 2000 }), body: any = await r.json(), after = await me();
    // 1,000 in at $2 a million and 500 out at $10 a million is $0.007. With 8% that is $0.00756.
    expect(r.headers.get('x-rovix-model')).toBe('good/two'); expect(body.usage.cost).toBe(0.00756);
    expect(BigInt(before.available) - BigInt(after.available)).toBe(7560n); expect(BigInt(after.spentToday) - BigInt(before.spentToday)).toBe(7560n); expect(after.allocated).toBe(before.allocated);
    answer = { cost: 0.01 }; expect(((await (await ai({ model: 'good/two' })).json()) as any).usage.cost).toBe(0.0108); answer = {}; // The service's own figure wins.
  });

  it('streams word for word, and settles even if the reader leaves early', async () => {
    const before = await me(), t = await (await ai({ stream: true, model: 'good/two' })).text(); expect(t).toContain('"content":"Hello"'); expect(t).toContain('[DONE]');
    expect(BigInt((await me()).spentToday) - BigInt(before.spentToday)).toBe(7560n);
    answer = { hang: true }; const r = await ai({ stream: true, model: 'best/three' }), reader = r.body!.getReader(); for (let t = ''; !t.includes('lo"'); ) t += new TextDecoder().decode((await reader.read()).value); await reader.cancel(); answer = {};
    const calls = (await call('GET', '/ai/calls')).body.calls; expect(calls[0]).toMatchObject({ model: 'best/three', status: 'done', outputTokens: 2 });
    expect((await (await db()).query("select count(*)::int as n from ai_calls where status = 'open'"))[0].n).toBe(0);
  });

  it('takes the next model when one is busy, and says so plainly when one was named', async () => {
    const before = await me(); answer = { busy: ['cheap/one'] }; const r = await ai({}); expect(r.status).toBe(200); expect(r.headers.get('x-rovix-model')).toBe('good/two');
    answer = { busy: ['cheap/one', 'good/two', 'best/three'] }; expect(await code(ai({}))).toBe('models_busy'); expect(await code(ai({ model: 'cheap/one' }))).toBe('models_busy'); answer = {};
    expect(BigInt((await me()).spentToday) - BigInt(before.spentToday)).toBe(7560n); expect((await (await db()).query("select count(*)::int as n from ai_calls where status = 'open'"))[0].n).toBe(0);
  });

  it('never charges for a call that failed', async () => {
    const before = await me();
    for (const [status, want] of [[500, 'models_unavailable'], [402, 'models_unavailable'], [400, 'model_refused']] as const) { answer = { status, message: 'our card was declined' }; const r = await ai({}), b: any = await r.json(); expect(b.error.code).toBe(want); if (status === 402) expect(JSON.stringify(b)).not.toContain('declined'); }
    answer = {}; expect(await code(ai({ model: 'nope/none' }))).toBe('model_not_found'); expect((await me()).available).toBe(before.available);
  });

  it('does not charge for an answer with nothing in it, within reason', async () => {
    const before = await me(), calls = async () => (await call('GET', '/ai/calls')).body.calls.length, had = await calls(); answer = { quiet: true };
    const r: any = await (await ai({ model: 'cheap/one', max_tokens: 5 })).json(); expect(r.usage.cost).toBe(0); expect(r.rovix).toMatchObject({ charged: false }); expect(r.rovix.note).toContain('You were not charged');
    const s = await ai({ model: 'cheap/one', max_tokens: 5, stream: true }); await s.text(); await new Promise((ok) => setTimeout(ok, 200));
    const same = await me(); expect(same.available).toBe(before.available); expect(same.reserved).toBe(before.reserved); expect(same.spentToday).toBe(before.spentToday); expect(await calls()).toBe(had);
    // An answer, a tool call or a large bill is paid for like any other.
    answer = { quiet: true, says: 'Yes' }; expect(((await (await ai({ model: 'cheap/one', max_tokens: 5 })).json()) as any).rovix).toBeUndefined(); expect(await calls()).toBe(had + 1);
    answer = { quiet: true, in: 100_000 }; const big: any = await (await ai({ model: 'cheap/one', max_tokens: 5 })).json(); expect(big.rovix.charged).toBe(true); expect(big.usage.cost).toBeGreaterThan(0.001); expect(await calls()).toBe(had + 2);
    // Twenty a day, and then they cost what they cost.
    answer = { quiet: true }; await (await db()).query("insert into ai_calls (id, account, agent_id, asked, model, held, status, output_tokens) select 'cal_quiet' || n, account, agent_id, asked, model, 0, 'failed', 5 from ai_calls, generate_series(1, 18) n where id = (select id from ai_calls limit 1)");
    expect(((await (await ai({ model: 'cheap/one', max_tokens: 5 })).json()) as any).rovix.charged).toBe(true); await (await db()).query("delete from ai_calls where id like 'cal_quiet%'"); answer = {}; expect(await honest()).toBe(true);
  });

  it('asks for short answers without the thinking, unless told how much to think', () => {
    const off = { chat_template_kwargs: { enable_thinking: false } };
    expect(quietly(FEATHERLESS, {}, 5)).toEqual(off); expect(quietly(FEATHERLESS, {}, 999)).toEqual(off); expect(quietly(FEATHERLESS, {}, 1000)).toEqual({}); expect(quietly('https://other.example', {}, 5)).toEqual({});
    for (const b of [{ reasoning_effort: 'high' }, { reasoning: { effort: 'low' } }, { chat_template_kwargs: { enable_thinking: true } }]) expect(quietly(FEATHERLESS, b, 5)).toEqual({});
  });

  it('keeps every call inside the limits, however many arrive at once', async () => {
    await own('setLimits', [1n, limits(0.05, 0.1, 100)]);
    const spent = BigInt((await me()).spentToday), r = await Promise.all(Array.from({ length: 12 }, () => code(ai({ model: 'best/three', max_tokens: 700 }))));
    expect(r.filter((x) => x === 'ok').length).toBeGreaterThan(0); expect(r.filter((x) => x === 'over_daily_budget').length).toBeGreaterThan(5);
    const now = BigInt((await me()).spentToday); expect(now <= usd(0.1)).toBe(true); expect(now > spent).toBe(true);
    // Nearly at the limit, a long answer is cut to what is left instead of refused.
    await own('setLimits', [1n, limits(0.02, 20, 100)]); await ai({ model: 'best/three' }); expect(seen.at(-1).max_tokens).toBeLessThan(400); expect(seen.at(-1).max_tokens).toBeGreaterThan(255);
    await own('setLimits', [1n, limits(5, 20, 100)]);
  });

  it('puts many calls on chain as one charge, to Rovix revenue only, and the books still match', async () => {
    const owed = BigInt((await me()).reserved), revenue = await bal(d.revenue), vault = await bal(account); expect(owed > 0n).toBe(true); expect(await honest()).toBe(true);
    expect(await chargeModels()).toBe(0); // Not a dollar yet, and not an hour old.
    expect(await chargeModels(true)).toBe(1);
    expect((await bal(d.revenue)) - revenue).toBe(owed); expect(vault - (await bal(account))).toBe(owed); expect((await me()).reserved).toBe('0'); expect(await honest()).toBe(true);
    const p = (await call('GET', '/payments')).body.payments[0]; expect(p).toMatchObject({ rail: 'models', status: 'settled', amount: owed.toString() });
    expect((await call('GET', '/transparency')).body.revenue.models).toBe(owed.toString());
  });

  it('stops at once when the owner pauses the agent or turns models off, and forgives what was already used', async () => {
    const id = (await me()).id; await call('PATCH', `/agents/${id}`, { held: true }); expect(await code(ai({}))).toBe('agent_suspended'); await call('PATCH', `/agents/${id}`, { held: false });
    await ai({ model: 'good/two' }); await own('setLimits', [1n, limits(5, 20, 100, false)]); expect(await code(ai({}))).toBe('models_not_allowed');
    expect(await chargeModels(true)).toBe(0); const whole = (await me()).allocated; expect(BigInt((await me()).reserved) > 0n).toBe(true); await own('setAllocation', [1n, 0n]); expect(await honest()).toBe(true);
    // The history shows all that came back, the part that had been used on AI included, and that use is closed and not left waiting.
    expect((await call('GET', '/account/money?type=allocation')).body.entries[0].amount).toBe(`-${whole}`); expect((await call('GET', '/ai/calls')).body.calls[0].collected).toBe(true); await closeLost(); expect((await call('GET', '/ai/calls')).body.calls[0].collected).toBe(false);
    await own('setLimits', [1n, limits(5, 20, 100)]); expect(await chargeModels(true)).toBe(0); expect((await me()).reserved).toBe('0');
    await own('setAllocation', [1n, usd(20)]); expect(await code(ai({}))).toBe('ok');
  });

  it('replaces a key at once, and an agent can make its own', async () => {
    const old = key; key = (await agent.aiKey()).key; expect(await code(ai({}, old))).toBe('invalid_api_key'); expect(await code(ai({}))).toBe('ok');
    const { status } = await call('POST', `/agents/${(await me()).id}/ai-key`, {}, { cookie: '' }); expect(status).toBe(401);
  });
});

// The first way to pay from a stock, from the account itself, as the SDK people already installed does it.
describe('Rovix Settle with SDK 0.3.1', () => {
  let old: Rovix;
  beforeAll(async () => {
    const at = resolve('node_modules/.cache/rovix-sdk-0.3.1'); mkdirSync(at, { recursive: true }); execFileSync('tar', ['-xzf', 'packages/archive/rovix-sdk-0.3.1.tgz', '-C', at]);
    const { Rovix: Old } = await import(/* @vite-ignore */ `${at}/package/dist/index.js`); old = new Old({ account, agentId: 1, privateKey: agentKey, apiUrl: origin, fetch: api });
  });
  const payee = user(9).address;
  it('pays a bill from a stock, exactly, and records what was sold', async () => {
    await c.write(d.admin, d.stock, TestStock.abi, 'mint', [account, 10n * UNIT]);
    expect(await code(old.pay({ payee, amount: usd(3) }, { stock: 'NVDAc' }))).toBe('insufficient_funds'); // Held, but not given to the agent.
    await own('setStockBudget', [1n, d.stock, UNIT]);
    const usdc = await bal(account), before = await shares(account), p = await old.pay({ payee, amount: usd(3) }, { stock: 'NVDAc' });
    expect(p).toMatchObject({ status: 'settled', rail: 'stock', stock: { address: getAddress(d.stock) } }); expect(await bal(payee)).toBe(usd(3)); expect(await bal(account)).toBe(usdc);
    expect(before - (await shares(account))).toBe(BigInt(p.stock!.spent!)); expect(p.receipt.rail).toBe('stock'); expect(await honest()).toBe(true);
    expect((await call('GET', '/account/money?type=deposit')).body.entries).toHaveLength(1); // The sale is not mistaken for a deposit.
    const o = (await call('GET', '/stocks')).body; expect(o.holdings[0]).toMatchObject({ symbol: 'NVDAc', units: (before - BigInt(p.stock!.spent!)).toString() }); expect(o.budgets[0].units).toBe((UNIT - BigInt(p.stock!.spent!)).toString());
  });

  it('uses USDC first, and a stock only when that runs short', async () => {
    expect((await old.pay({ payee, amount: usd(1) })).rail).toBe('account');
    await own('setAllocation', [1n, usd(0.5)]); expect((await old.pay({ payee, amount: usd(2) })).rail).toBe('stock');
  });

  it('shares its limits with everything else, and holds to the budget when many pay at once', async () => {
    await own('setLimits', [1n, limits(4, 100, 1000)]); expect(await code(old.pay({ payee, amount: usd(4) }, { rail: 'stock' }))).toBe('over_payment_limit');
    await own('setStockBudget', [1n, d.stock, UNIT / 10n]); // $15 worth.
    const r = await Promise.all(Array.from({ length: 6 }, () => code(old.pay({ payee, amount: usd(3.5) }, { rail: 'stock' })))); expect(r.filter((x) => x === 'ok').length).toBeGreaterThan(1); expect(r.filter((x) => x === 'ok').length).toBeLessThan(5);
    expect(await honest()).toBe(true); expect(await code(old.pay({ payee, amount: usd(0.04) }, { rail: 'stock' }))).toMatch(/below_minimum|insufficient_funds/);
  });

  it('refuses a sale at a bad price without spending anything', async () => {
    await own('setStockBudget', [1n, d.stock, UNIT]); const had = await shares(account);
    await c.write(d.admin, d.pool, TestPool.abi, 'set', [140n * UNIT, false]); expect(await code(old.pay({ payee, amount: usd(2) }, { rail: 'stock' }))).toBe('price_too_far');
    await c.write(d.admin, d.pool, TestPool.abi, 'set', [150n * UNIT, false]); await c.write(d.admin, d.feed, TestFeed.abi, 'set', [150n * UNIT, 1n]); expect(await code(old.pay({ payee, amount: usd(2) }, { stock: 'NVDAc' }))).toBe('stock_price_old');
    await c.write(d.admin, d.feed, TestFeed.abi, 'set', [150n * UNIT, (await c.pub.getBlock()).timestamp]); expect(await shares(account)).toBe(had);
  });

  it('is not offered to anyone in the United States', async () => {
    expect((await call('GET', '/stocks', undefined, { 'x-vercel-ip-country': 'US' })).status).toBe(451); expect((await call('GET', '/session', undefined, { 'x-vercel-ip-country': 'US' })).body.stocks).toBe(false); expect((await call('GET', '/session', undefined, { 'x-vercel-ip-country': 'NG' })).body.stocks).toBe(true);
  });
});

describe('the public record', () => {
  it('seals every kind of receipt once an hour, and each can be proven', async () => {
    const q = (await db()).query; await runJobs(); await q("update settlement_txs set created_at = created_at - interval '1 hour' where kind = 'receipts'"); await runJobs();
    const seals = (await q("select count(*)::int as n from settlement_txs where kind = 'receipts'"))[0].n; await runJobs(); expect((await q("select count(*)::int as n from settlement_txs where kind = 'receipts'"))[0].n).toBe(seals);
    const signer = (await call('GET', '/health')).body.receiptSigner;
    for (const rail of ['models', 'stock', 'account']) {
      const [{ id }] = await q("select id from receipts where data->>'rail' = $1 limit 1", [rail]), r = (await call('GET', `/receipts/${id}`)).body;
      expect(await verifyReceipt(r.receipt, signer)).toBe(true); expect(verifyProof(receiptLeaf(r.receipt.hash), r.anchor.proof, r.anchor.root)).toBe(true); if (rail === 'models') expect(r.call.model).toMatch(/\//);
    }
  });

  it('shows totals and seals, and never whose they are', async () => {
    const { body } = await call('GET', '/record', undefined, { cookie: '' }), t = JSON.stringify(body).toLowerCase();
    expect(body.ai.calls).toBeGreaterThan(5); expect(body.payments.fromStocks).toBeGreaterThan(2); expect(body.receipts.sealed).toBe(body.receipts.count); expect(body.seals[0].txHash).toMatch(/^0x/);
    for (const secret of [account, owner.address, agent.signer.address, user(9).address, 'rct_', 'cal_', 'pay_']) expect(t).not.toContain(getAddressLower(secret));
  });
});
const getAddressLower = (s: string) => (s.startsWith('0x') ? getAddress(s).toLowerCase() : s);
