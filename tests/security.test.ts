import { createServer, type Server } from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { toHex, type Address, type Hex } from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { Rovix, RovixProvider, paymentTypedData } from '@rovix/sdk';
import { startChain, deployProtocol, openAccount, user, usd, type Chain, type Deployment, RovixAccountAbi as A, RovixRevenueAbi as V, RovixProtocolAbi as P, TestUSDC } from './chain';
import { TestSigner } from '../contracts/abi/test';
import { handle } from '@/server/api';
import { openai } from '@/server/openai';
import { collectCredits, settlePending } from '@/server/payments';
import { reconcileAccount } from '@/server/reconcile';
import { sync } from '@/server/sync';
import { closeDb, db } from '@/server/db';
import { resetEnv } from '@/server/env';
import { resetChain } from '@/server/chain';
import { closeLost, forgetModels } from '@/server/models';
import { post } from '@/server/ledger';

// Attacks on Rovix, each one written as somebody trying to get something for nothing or to
// stop it for everyone else. A real local chain, a stand-in model service.
let c: Chain, d: Deployment, model: Server, answer: any = {}, asked: any[] = [];
const origin = 'http://rovix.test', thief = user(2), shop = user(3), other = user(5), key = generatePrivateKey(), k2 = generatePrivateKey(), S: Record<string, string> = {}, at: Record<string, Address> = {};
const api: typeof fetch = async (input, init) => handle(new Request(input as any, init));
const call = async (method: string, path: string, o: { body?: unknown; who?: string; key?: string; headers?: Record<string, string> } = {}) => { const res = await handle(new Request(`${origin}/api/v1${path}`, { method, body: o.body === undefined ? undefined : JSON.stringify(o.body), headers: { host: 'rovix.test', ...(o.who ? { cookie: `rovix_session=${S[o.who]}` } : {}), ...(o.key ? { authorization: `Bearer ${o.key}` } : {}), ...o.headers } })); return { status: res.status, res, body: (await res.clone().json().catch(() => null)) as any }; };
const signIn = async (w: any) => { const { body } = await call('POST', '/auth/start', { body: { address: w.address } }), r = await call('POST', '/auth/finish', { body: { message: body.message, signature: await w.signMessage({ message: body.message }) } }); return /rovix_session=([^;]+)/.exec(r.res.headers.get('set-cookie')!)![1]; };
const L = (a: number, b: number, m: number, o = {}) => ({ perPayment: usd(a), daily: usd(b), monthly: usd(m), approvedPayeesOnly: false, modelsDaily: usd(b), ...o });
const q = async (sql: string, p: unknown[] = []) => (await db()).query(sql, p), caught = async () => { for (let i = 0; i < 20; i++) { const r = await sync(); if (r.behind === 0n) return; } throw new Error('the books are stuck'); };
const own = async (w: any, name: string, fn: string, args: unknown[]) => { const r = await c.write(w, at[name], A, fn, args); await caught(); return r; }, code = async (p: Promise<any>) => { try { const r = await p; return r instanceof Response ? ((await r.json()) as any).error?.code ?? 'ok' : 'ok'; } catch (e: any) { return e.code ?? e.message; } };
const agentOf = async (name: string, n = 1) => (await q('select * from agents where account = $1 and chain_id_num = $2', [at[name].toLowerCase(), n]))[0], rovix = (name: string, k: Hex, n = 1) => new Rovix({ account: at[name], agentId: n, privateKey: k, apiUrl: origin, fetch: api });
const bal = (a: Address) => c.read<bigint>(d.usdc, TestUSDC.abi, 'balanceOf', [a]);
let shopKey = '', svc: any, ai = '';
const chat = (body: any, k = ai) => openai(new Request(`${origin}/v1/chat/completions`, { method: 'POST', headers: { authorization: `Bearer ${k}` }, body: JSON.stringify({ messages: [{ role: 'user', content: 'Hi there' }], ...body }) }));

beforeAll(async () => {
  model = createServer((req, res) => { let t = ''; req.on('data', (x) => (t += x)); req.on('end', () => {
    if (req.url === '/models') return res.end(JSON.stringify({ data: [{ id: 'good/two', name: 'two', context_length: 128000, pricing: { prompt: '0.000002', completion: '0.00001' }, supported_parameters: ['tools', 'response_format'], architecture: { input_modalities: ['text'], output_modalities: ['text'] }, benchmarks: { artificial_analysis: { intelligence_index: 60 } } }] }));
    const b = JSON.parse(t); asked.push(b);
    if (b.stream) { res.setHeader('content-type', 'text/event-stream'); for (const x of answer.chunks ?? []) res.write(`data: ${JSON.stringify({ choices: [{ delta: x }] })}\n\n`); return; }
    if (answer.status) { res.statusCode = answer.status; return res.end('{}'); }
    const send = () => res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: 'Hello' } }], usage: { prompt_tokens: answer.in ?? 1000, completion_tokens: Math.min(answer.out ?? 500, b.max_tokens) } })); answer.wait ? setTimeout(send, answer.wait) : send();
  }); });
  const port = await new Promise<number>((ok) => model.listen(0, () => ok((model.address() as any).port)));
  c = await startChain(); d = await deployProtocol(c);
  Object.assign(process.env, { NEXT_PUBLIC_ROVIX_CHAIN: '31337', NEXT_PUBLIC_ROVIX_PROTOCOL: d.protocol, ROVIX_RPC_URL: c.rpcUrl, ROVIX_OPERATOR_KEY: toHex(d.operator.getHdKey().privateKey!), DATABASE_URL: process.env.TEST_DATABASE_URL ?? 'memory:', ROVIX_MODELS_URL: `http://127.0.0.1:${port}`, ROVIX_MODELS_KEY: 'upstream' });
  resetEnv(); resetChain(); forgetModels();
  for (const [n, w] of [['thief', thief], ['shop', shop], ['other', other]] as const) { S[n] = await signIn(w); at[n] = await openAccount(c, d, w, usd(1000)); } await caught();
  await own(thief, 'thief', 'createAgent', [privateKeyToAccount(key).address, L(100, 500, 900), usd(400), []]); await own(other, 'other', 'createAgent', [privateKeyToAccount(k2).address, L(100, 500, 900), usd(400), []]);
  await call('PUT', '/provider', { who: 'shop', body: { name: 'Shop', payout: shop.address } }); shopKey = (await call('POST', '/api-keys', { who: 'shop', body: { name: 's', scopes: ['provider'] } })).body.secret;
  svc = (await call('POST', '/provider/services', { key: shopKey, body: { name: 'Report', category: 'research', pricing: 'fixed', unitPrice: usd(20).toString() } })).body.service;
  ai = (await call('POST', `/agents/${(await agentOf('thief')).id}/ai-key`, { who: 'thief', body: {} })).body.key;
});
afterAll(async () => { await closeDb(); c?.stop(); model?.close(); for (const k of ['ROVIX_MODELS_URL', 'ROVIX_MODELS_KEY']) delete process.env[k]; });
const seller = () => new RovixProvider({ apiKey: shopKey, serviceId: svc.id, apiUrl: origin, fetch: api });

describe('getting something without paying', () => {
  it('a second payment signed with the same number does not make a receipt for the first', async () => {
    const r = await seller().createRequest(), g = await agentOf('thief'), nonce = 777n, deadline = BigInt(Math.floor(Date.now() / 1000) + 600), me = privateKeyToAccount(key), quote: any = await rovix('thief', key).quote({ requestId: r.id });
    const real = { agentId: 1n, payee: shop.address, amount: usd(20), maxFee: BigInt(quote.fee), nonce, deadline, ref: quote.sign.ref as Hex }, { authorize } = await import('@/server/payments');
    const { payment } = await authorize(g.id, { rail: 'account', requestId: r.id, maxFee: quote.fee, nonce: nonce.toString(), deadline: Number(deadline), signature: await me.signTypedData(paymentTypedData(31337, at.thief, real)) });
    const fake = { ...real, payee: thief.address, amount: 1n, maxFee: 0n }; await c.write(thief, at.thief, A, 'pay', [fake, 0n, await me.signTypedData(paymentTypedData(31337, at.thief, fake))]); await caught(); await settlePending();
    const [p] = await q('select * from payments where id = $1', [payment.id]); expect(await bal(shop.address)).toBe(0n); expect(p.status).toBe('failed'); expect(await q('select 1 from receipts where payment_id = $1', [p.id])).toHaveLength(0);
    expect((await call('GET', `/payment-requests/${r.id}`)).body.request.status).toBe('open'); expect((await q("select amount::text, payee from payments where direct and account = $1", [at.thief.toLowerCase()]))[0]).toMatchObject({ amount: '1', payee: thief.address.toLowerCase() });
    expect((await reconcileAccount(at.thief.toLowerCase()))!.ok).toBe(true); expect((await q("select balance::text as b from ledger_accounts where id = $1", [`agent:${g.id}:held`]))[0]?.b ?? '0').toBe('0');
  });

  it('nobody can pose as a seller by naming its address, to undo a payment or read its sales', async () => {
    await own(thief, 'thief', 'buyCredits', [usd(50)]); await own(thief, 'thief', 'allocateCredits', [1n, usd(50)]);
    const paid = await rovix('thief', key).pay({ requestId: (await seller().createRequest()).id }, { rail: 'credits' }); expect(paid.status).toBe('accepted');
    const r = await call('PUT', '/provider', { who: 'thief', body: { name: 'Not the shop', payout: shop.address } }); expect(r.status).toBe(403);
    await call('PUT', '/provider', { who: 'thief', body: { name: 'Thief', payout: thief.address } }); await q('update providers set payout = $1 where name = $2', [shop.address.toLowerCase(), 'Thief']); // As a row from before the rule.
    const tk = (await call('POST', '/api-keys', { who: 'thief', body: { name: 't', scopes: ['provider'] } })).body.secret;
    expect((await call('POST', '/refunds', { key: tk, body: { paymentId: paid.id } })).status).toBe(404); expect((await call('GET', '/provider', { key: tk })).body.payments).toHaveLength(0); expect((await call('GET', '/provider', { key: tk })).body.totals.waiting).toBe('0');
    expect((await q('select status from payments where id = $1', [paid.id]))[0].status).toBe('accepted'); expect((await call('GET', '/provider', { key: shopKey })).body.totals.waiting).toBe(usd(20).toString());
    expect((await call('POST', '/refunds', { key: shopKey, body: { paymentId: paid.id, amount: '1000' } })).status).toBe(200); // The real seller still can.
  });

  it('a payment made from a stock is only refunded when the money really goes back', async () => {
    const g = await agentOf('thief'); await q("insert into payments (id, rail, account, agent_id, signer, payee, service_id, amount, fee, max_fee, nonce, ref, status) values ('pay_stock','stock',$1,$2,$3,$4,$5,5000000,0,0,424242,'0x','settled')", [g.account, g.id, g.signer, shop.address.toLowerCase(), svc.id]);
    expect((await call('POST', '/refunds', { key: shopKey, body: { paymentId: 'pay_stock' } })).body.error.code).toBe('transfer_required');
  });

  it('a strange answer length does not buy a long answer for nothing', async () => {
    for (const max_tokens of [-1, -5, 0.5, 1e12, '-1', [1], 'x']) { asked = []; await q('delete from rate_limits'); const r = await code(chat({ max_tokens })); if (r === 'ok') { expect(Number.isInteger(asked[0].max_tokens) && asked[0].max_tokens >= 1 && asked[0].max_tokens <= 128000).toBe(true); expect((await q('select price from ai_calls order by created_at desc limit 1'))[0].price).toBe(7560n); } else expect(r).toBe('invalid_request'); }
  });

  it('only the parts of a request we know are passed on', async () => {
    asked = []; await chat({ best_of: 20, n: 1, use_beam_search: true, prompt_logprobs: 5, api_key: 'x', temperature: 0.2, response_format: { type: 'text' } }); expect(asked[0]).toMatchObject({ temperature: 0.2, response_format: { type: 'text' } }); for (const k of ['best_of', 'use_beam_search', 'prompt_logprobs', 'api_key', 'n']) expect(asked[0]).not.toHaveProperty(k);
  });

  it('reading the thinking and leaving before the answer is still paid for', async () => {
    for (const chunks of [[{ reasoning_content: 'a long thought. '.repeat(500) }], [{ role: 'assistant' }]]) {
      answer = { chunks }; const r = await chat({ stream: true, max_tokens: 4000, messages: [{ role: 'user', content: 'x'.repeat(30_000) }] }), reader = r.body!.getReader(); await reader.read(); await new Promise((ok) => setTimeout(ok, 50)); await reader.cancel(); answer = {};
      const [x] = await q('select * from ai_calls order by created_at desc limit 1'); expect(x.status).toBe('done'); expect(x.price > usd(0.02)).toBe(true); if ('reasoning_content' in chunks[0]) expect(x.output_tokens).toBeGreaterThan(1500);
    }
  });

  it('text that takes more tokens than it has letters is charged for what it was', async () => {
    answer = { in: 90_000, out: 100 }; await chat({ max_tokens: 100, messages: [{ role: 'user', content: '\u{1F468}\u200D'.repeat(8_000) }] }); answer = {}; expect((await q('select price from ai_calls order by created_at desc limit 1'))[0].price).toBe(195_480n);
  });

  it('an owner cannot use AI and take the money back before it is charged, over and over', async () => {
    await q('delete from rate_limits'); const free = await openAccount(c, d, user(8), usd(100)); at.free = free; S.free = await signIn(user(8)); await caught(); await own(user(8), 'free', 'createAgent', [privateKeyToAccount(generatePrivateKey()).address, L(50, 90, 90), usd(90), []]);
    const k = (await call('POST', `/agents/${(await agentOf('free')).id}/ai-key`, { who: 'free', body: {} })).body.key; answer = { out: 20_000 }; let got = 0n; const before = await bal(d.revenue);
    for (let round = 0; round < 4; round++) { for (let i = 0; i < 6; i++) await code(chat({ max_tokens: 20_000 }, k)); await own(user(8), 'free', 'setAllocation', [1n, 0n]); await own(user(8), 'free', 'setAllocation', [1n, usd(80)]); }
    answer = {}; got = (await q('select coalesce(sum(price), 0)::text as n from ai_calls where account = $1', [free.toLowerCase()]))[0].n; const paid = (await bal(d.revenue)) - before; expect(BigInt(got) - paid <= usd(0.6)).toBe(true);
  });

  it('one account cannot take every place at the model service', async () => {
    await q('delete from rate_limits'); answer = { wait: 400, out: 1, in: 1 }; const all = await Promise.all(Array.from({ length: 30 }, () => code(chat({ max_tokens: 5 })))); answer = {}; expect(all.filter((x) => x === 'ok').length).toBeLessThanOrEqual(10); expect(all).toContain('too_many_at_once'); expect(await code(chat({ max_tokens: 5 }))).toBe('ok');
  });
});

describe('stopping it for everyone else', () => {
  it('a seller paid into its own Rovix account does not break the books', async () => {
    expect((await call('PUT', '/provider', { who: 'shop', body: { name: 'Shop', payout: at.shop } })).status).toBe(200);
    expect((await rovix('thief', key).pay({ requestId: (await seller().createRequest()).id }, { rail: 'credits' })).status).toBe('accepted'); await collectCredits({ payee: at.shop.toLowerCase() }); await caught();
    await own(shop, 'shop', 'withdraw', [shop.address, usd(1020)]); expect((await reconcileAccount(at.shop.toLowerCase()))!.ok).toBe(true);
    await call('PUT', '/provider', { who: 'shop', body: { name: 'Shop', payout: shop.address } });
  });

  it('money sent straight to the revenue contract does not break the books when it is used', async () => {
    await c.write(d.admin, d.usdc, TestUSDC.abi, 'mint', [d.revenue, usd(5)]); const all = await c.read<bigint>(d.revenue, V, 'unsplit'); await c.write(d.admin, d.revenue, V, 'deduct', [d.admin.address, all, 'costs']); await caught();
  });

  it('one account whose books are wrong is put on hold, and the rest go on', async () => {
    const a = at.other.toLowerCase(); await (await db()).tx((t) => post(t, { type: 'withdrawal', account: a, moves: [[`free:${a}`, `vault:${a}`, usd(600)]] })); await own(other, 'other', 'setAllocation', [1n, usd(900)]);
    expect((await q('select hold from accounts where address = $1', [a]))[0].hold).toBeTruthy(); await own(shop, 'shop', 'setFrozen', [true]); expect((await q('select frozen from accounts where address = $1', [at.shop.toLowerCase()]))[0].frozen).toBe(true); await own(shop, 'shop', 'setFrozen', [false]);
  });

  it('a flood of changes is taken in pieces', async () => {
    const list = (n: number) => Array.from({ length: 200 }, (_, i) => `0x${(n * 1000 + i + 1).toString(16).padStart(40, '0')}`); for (let n = 0; n < 4; n++) await c.write(thief, at.thief, A, 'setPayees', [1n, list(n), true]); await caught(); expect(Number((await q('select count(*)::int as n from agent_payees'))[0].n)).toBe(800); expect((await reconcileAccount(at.thief.toLowerCase()))!.ok).toBe(true);
  });

  it('a key that burns gas cannot hold up other payments', async () => {
    await q('delete from rate_limits'); const signer = await c.deploy(thief, TestSigner.abi, TestSigner.bytecode); await own(thief, 'thief', 'createAgent', [signer, L(100, 500, 900), usd(100), []]);
    const g = await agentOf('thief', 2), { authorize } = await import('@/server/payments'), to = user(9).address, soon = Math.floor(Date.now() / 1000) + 900; let made = 0;
    for (let i = 1; i <= 3; i++) await authorize(g.id, { rail: 'account', payee: to, amount: usd(1).toString(), maxFee: '15000', nonce: String(i), deadline: soon, signature: '0x1234' }).then(() => made++, () => {});
    await c.write(thief, signer, TestSigner.abi, 'turn', [true]); await c.write(d.admin, d.usdc, TestUSDC.abi, 'mint', [at.shop, usd(50)]); await own(shop, 'shop', 'createAgent', [privateKeyToAccount(k2).address, L(100, 500, 900), usd(10), []]);
    expect((await rovix('shop', k2).pay({ payee: to, amount: usd(1) }, { rail: 'account', timeoutMs: 15_000 })).status).toBe('settled'); expect((await q("select 1 from payments where agent_id = $1 and status in ('authorized','submitted')", [g.id])).length).toBe(0); void made;
  }, 60_000);
});

describe('found in the second review', () => {
  const pick = async (n: string) => (await agentOf(n)).id;
  it('an AI key made with a stolen agent key stops with that key', async () => {
    const k = generatePrivateKey(), w = user(13); S.v = await signIn(w); at.v = await openAccount(c, d, w, usd(200)); await caught(); await own(w, 'v', 'createAgent', [privateKeyToAccount(k).address, L(50, 90, 90), usd(80), []]); await q('delete from rate_limits');
    const { key: stolen } = await rovix('v', k).aiKey(); expect(await code(chat({ max_tokens: 5 }, stolen))).toBe('ok'); await own(w, 'v', 'changeSigner', [1n, privateKeyToAccount(k2).address]); expect(await code(chat({ max_tokens: 5 }, stolen))).toBe('invalid_api_key');
  });

  it('a payment that failed for a passing reason can be tried again under the same name, and is only ever paid once', async () => {
    const r = await seller().createRequest(), a = rovix('v', k2), go = () => code(a.pay({ requestId: r.id }, { rail: 'account', idempotencyKey: `mcp_${r.id}` })); await c.write(d.admin, d.protocol, P, 'setPaused', [true]); expect(await go()).toBe('protocol_paused'); await c.write(d.admin, d.protocol, P, 'setPaused', [false]);
    const had = await bal(shop.address); expect(await go()).toBe('ok'); expect(await go()).toBe('request_paid'); expect((await bal(shop.address)) - had).toBe(usd(20));
    // One whose signature has been on Base could still settle there, so it is not replaced until its deadline has passed.
    await q("update payments set status = 'failed', failure = 'x', failure_code = 'x', sent = true where idempotency_key = $1", [`mcp_${r.id}`]); await q("update payment_requests set status = 'open', payment_id = null where id = $1", [r.id]); expect(await go()).toBe('x');
  });

  it('keeps an agent inside its own daily AI limit', async () => {
    await q('delete from rate_limits'); await own(user(13), 'v', 'setLimits', [1n, { ...L(50, 90, 90), modelsDaily: usd(0.03) }]); const k = (await call('POST', `/agents/${await pick('v')}/ai-key`, { who: 'v', body: {} })).body.key; const all = []; for (let i = 0; i < 6; i++) all.push(await code(chat({ max_tokens: 500 }, k)));
    expect(all).toContain('ok'); expect(all.at(-1)).toBe('over_ai_budget'); expect(BigInt((await q("select sum(price)::text as n from ai_calls where agent_id = $1 and created_at >= date_trunc('day', now())", [await pick('v')]))[0].n) <= usd(0.03)).toBe(true); expect((await agentOf('v')).models_daily).toBe(usd(0.03));
  });

  it('a crowd of throwaway accounts costs little, and does not shut out anyone new', async () => {
    let lost = 0n; for (let i = 0; i < 22; i++) {
      const w = privateKeyToAccount(generatePrivateKey()); await c.test.setBalance({ address: w.address, value: 10n ** 18n }); await q('delete from rate_limits'); S.t = await signIn(w); at.t = await openAccount(c, d, w as any, usd(2)); await caught(); await own(w, 't', 'createAgent', [privateKeyToAccount(generatePrivateKey()).address, L(50, 90, 90), usd(2), []]);
      const k = (await call('POST', `/agents/${await pick('t')}/ai-key`, { who: 't', body: {} })).body.key; answer = { out: 20_000 }; expect(await code(chat({ max_tokens: 20_000 }, k))).toBe('ok'); answer = {}; if (i === 21) { lost = (await q('select price from ai_calls order by created_at desc limit 1'))[0].price; break; } await own(w, 't', 'setAllocation', [1n, 0n]);
    }
    expect(lost <= 25_000n).toBe(true); expect(lost > 0n).toBe(true); // By then a new one gets two cents until it has paid, and is still let in.
    const k = (await call('POST', `/agents/${await pick('t')}/ai-key`, { who: 't', body: {} })).body.key; for (let i = 0; i < 6; i++) expect(await code(chat({ max_tokens: 1500 }, k))).toBe('ok');
  }, 120_000);

  it('goes on at once when another transaction took the place of one of ours', async () => {
    const id = await pick('v'), { authorize } = await import('@/server/payments'), me = privateKeyToAccount(k2), nonce = 991n, deadline = BigInt(Math.floor(Date.now() / 1000) + 900), to = user(14).address, m = { agentId: 1n, payee: to, amount: usd(1), maxFee: 15_000n, nonce, deadline, ref: `0x${'0'.repeat(64)}` as Hex };
    const { payment } = await authorize(id, { rail: 'account', payee: to, amount: usd(1).toString(), maxFee: '15000', nonce: nonce.toString(), deadline: Number(deadline), signature: await me.signTypedData(paymentTypedData(31337, at.v, m)) });
    // As if we had sent it in a transaction whose place was then taken: one signed for a place that is long gone.
    const raw = await d.operator.signTransaction({ chainId: 31337, type: 'eip1559', to: d.settlement, data: '0x', gas: 100_000n, nonce: 0, maxFeePerGas: 1n, maxPriorityFeePerGas: 1n }); await q("insert into settlement_txs (hash, kind, raw, payload) values ($1, 'payments', $2, $3)", [`0x${'ab'.repeat(32)}`, raw, JSON.stringify({ payments: [payment.id] })]); await q("update payments set status = 'submitted', sent = true where id = $1", [payment.id]);
    await settlePending(); await caught(); expect((await q('select status from payments where id = $1', [payment.id]))[0].status).toBe('settled'); expect(await bal(to)).toBe(usd(1)); expect((await q("select status from settlement_txs where hash = $1", [`0x${'ab'.repeat(32)}`]))[0].status).toBe('dropped');
  }, 60_000);

  it('keeps a job to one worker for as long as it takes', async () => {
    let two = false; const { withLease } = await import('@/server/db'), long = withLease('long', 1, () => new Promise((ok) => setTimeout(ok, 2600))); await new Promise((ok) => setTimeout(ok, 1900)); await withLease('long', 1, async () => { two = true; }); await long; expect(two).toBe(false);
  });

  it('asks about stocks by where the owner is, not where the agent runs', async () => {
    const from = async (country: string) => { await handle(new Request(`${origin}/api/v1/session`, { headers: { host: 'rovix.test', cookie: `rovix_session=${S.v}`, 'x-vercel-ip-country': country } })); }, ask = () => code(rovix('v', k2).quote({ payee: shop.address, amount: usd(1) }, 'stock'));
    await from('US'); expect(await ask()).toBe('stocks_not_offered'); await from('NG'); expect(await ask()).not.toBe('stocks_not_offered');
  });

  it('shows how things are to the wallet that runs Rovix, and nobody else', async () => {
    S.admin = await signIn(d.admin); expect((await call('GET', '/session', { who: 'admin' })).body.admin).toBe(true); expect((await call('GET', '/session', { who: 'shop' })).body.admin).toBe(false); expect((await call('GET', '/admin', { who: 'shop' })).status).toBe(403); expect((await call('GET', '/admin')).status).toBe(401); expect((await call('DELETE', '/admin/problems/job', { who: 'shop' })).status).toBe(403);
    await c.write(d.admin, d.protocol, P, 'announceOperator', [user(15).address]); await caught(); const v = (await call('GET', '/admin', { who: 'admin' })).body; expect(v.operators).toHaveLength(2); expect(v.operators[0]).toMatchObject({ ours: true, active: true }); expect(v.operators[1]).toMatchObject({ address: user(15).address, active: false }); expect(v.operators[1].readyAt * 1000 > Date.now()).toBe(true); expect(v.problems.map((p: any) => p.code)).toContain('holds');
    const h = (await call('GET', '/health')).body; expect(h.problems).toContain('holds'); expect(JSON.stringify(h.problems)).not.toMatch(/0x|account/); await c.write(d.admin, d.protocol, P, 'removeOperator', [user(15).address]);
  });

  it('says when the AI service turns us away, until it lets us in again', async () => {
    await q('delete from rate_limits'); const { problems } = await import('@/server/watch'), has = async () => (await problems()).some((p) => p.code === 'ai_key'); answer = { status: 402 }; expect(await code(chat({ max_tokens: 5 }))).toBe('models_unavailable'); expect(await has()).toBe(true); answer = {}; expect(await code(chat({ max_tokens: 5 }))).toBe('ok'); expect(await has()).toBe(false);
  });
});

describe('getting in as someone else', () => {
  it('never writes a sign-in message for another address, whatever a request claims', async () => {
    process.env.NEXT_PUBLIC_SITE_URL = 'https://www.rovix.sbs';
    try {
      for (const headers of [{ host: 'evil.test' }, { host: 'www.rovix.sbs', 'x-forwarded-host': 'evil.test', 'x-forwarded-proto': 'https' }] as Record<string, string>[]) { const r = await call('POST', '/auth/start', { headers, body: { address: thief.address } }); expect(r.body?.message ?? '').not.toContain('evil.test'); expect(r.status).toBe(421); }
      const ok = await call('POST', '/auth/start', { headers: { host: 'www.rovix.sbs', 'x-forwarded-proto': 'https' }, body: { address: thief.address } }); expect(ok.body.message).toContain('www.rovix.sbs wants you to sign in');
    } finally { delete process.env.NEXT_PUBLIC_SITE_URL; }
  });

  it('another site cannot sign a visitor in or out', async () => {
    for (const from of ['https://evil.test', 'null']) for (const p of ['/auth/start', '/auth/finish', '/auth/end']) expect((await call('POST', p, { headers: { origin: from }, body: { address: thief.address, message: 'x', signature: '0x12' } })).status).toBe(403);
  });

  it('an owner who gave an account away can no longer see it', async () => {
    const heir = user(10); S.heir = await signIn(heir); S.old = await signIn(user(8)); await c.write(user(8), at.free, A, 'transferOwnership', [heir.address]); await c.write(heir, at.free, A, 'acceptOwnership'); await caught(); S.old = await signIn(user(8));
    expect((await call('GET', '/account', { who: 'old' })).body.error?.code).toBe('no_account'); expect((await call('GET', '/me', { who: 'old' })).body.account).toBeNull();
  });

  it('answers a broken address calmly', async () => { expect((await handle(new Request(`${origin}/api/v1/%E0%A4%A`))).status).toBe(404); });
  it('keeps no call open for free when a server goes away', async () => { expect(await closeLost()).toBe(0); });
});
