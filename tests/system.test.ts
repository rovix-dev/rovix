import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { getAddress, keccak256, toHex, zeroHash, type Address, type Hex } from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { Rovix, RovixProvider, paymentTypedData, receiptLeaf, requestMessage, verifyProof, verifyReceipt, voucherTypedData } from '@rovix/sdk';
import { startChain, deployProtocol, openAccount, user, usd, type Chain, type Deployment, RovixAccountAbi as A, RovixProtocolAbi as P, RovixReserveAbi as R, TestUSDC } from './chain';
import { handle } from '@/server/api';
import { runJobs } from '@/server/jobs';
import { closeDb, db } from '@/server/db';
import { resetEnv } from '@/server/env';
import { resetChain } from '@/server/chain';
import { post } from '@/server/ledger';

let c: Chain, d: Deployment, account: Address, session = '', providerSession = '', providerKey = '', readKey = '';
const owner = user(2), providerOwner = user(3), payout = user(3).address, origin = 'http://rovix.test';
const agentKey = generatePrivateKey(), agentAddr = privateKeyToAccount(agentKey).address;
let agent: Rovix, svc: Record<string, any> = {};

const api: typeof fetch = async (input, init) => handle(new Request(input as any, init));
const call = async (method: string, path: string, o: { body?: unknown; session?: string; key?: string; headers?: Record<string, string> } = {}) => {
  const res = await handle(new Request(`${origin}/api/v1${path}`, { method, body: o.body === undefined ? undefined : JSON.stringify(o.body), headers: { host: 'rovix.test', ...(o.session ? { cookie: `rovix_session=${o.session}` } : {}), ...(o.key ? { authorization: `Bearer ${o.key}` } : {}), ...o.headers } }));
  return { status: res.status, res, body: await res.clone().json().catch(() => null) as any };
};
const signIn = async (who: typeof owner) => {
  const { body } = await call('POST', '/auth/start', { body: { address: who.address } });
  const r = await call('POST', '/auth/finish', { body: { message: body.message, signature: await who.signMessage({ message: body.message }) } });
  expect(r.status).toBe(200);
  return /rovix_session=([^;]+)/.exec(r.res.headers.get('set-cookie')!)![1];
};
const own = async (fn: string, args: unknown[]) => { const r = await c.write(owner, account, A, fn, args); const s = await call('POST', '/account/sync', { session, body: { txHash: r.transactionHash } }); expect(s.status).toBe(200); return s.body; };
const usdc = (a: Address) => c.read<bigint>(d.usdc, TestUSDC.abi, 'balanceOf', [a]);
const overview = async () => (await call('GET', '/account', { session })).body;
const limits = (a: number, b: number, m: number, only = false, models = false) => ({ perPayment: usd(a), daily: usd(b), monthly: usd(m), approvedPayeesOnly: only, modelsDaily: models ? usd(b) : 0n });
const reconciled = async () => { await (await db()).query('delete from rate_limits'); const r = await call('POST', '/account/sync', { session, body: {} }); await (await db()).query('update accounts set reconciled_at = null'); const s = await call('POST', '/account/sync', { session, body: {} }); void r; return s.body.reconciled; };
const code = async (p: Promise<unknown>) => { try { await p; return 'ok'; } catch (e: any) { return e.code ?? e.message; } };

beforeAll(async () => {
  c = await startChain(); d = await deployProtocol(c);
  Object.assign(process.env, { NEXT_PUBLIC_ROVIX_CHAIN: '31337', NEXT_PUBLIC_ROVIX_PROTOCOL: d.protocol, ROVIX_RPC_URL: c.rpcUrl, ROVIX_OPERATOR_KEY: toHex(d.operator.getHdKey().privateKey!), DATABASE_URL: process.env.TEST_DATABASE_URL ?? 'memory:' });
  resetEnv(); resetChain();
});
afterAll(async () => { await closeDb(); c?.stop(); });

describe('getting started', () => {
  it('signs in once per message, and refuses the wrong wallet, a replay or another site', async () => {
    const { body } = await call('POST', '/auth/start', { body: { address: owner.address } });
    expect(body.message).toContain('does not move money');
    const wrong = await call('POST', '/auth/finish', { body: { message: body.message, signature: await providerOwner.signMessage({ message: body.message }) } });
    expect(wrong.status).toBe(401);
    const spent = await call('POST', '/auth/finish', { body: { message: body.message, signature: await owner.signMessage({ message: body.message }) } });
    expect(spent.status).toBe(401);
    const { body: b2 } = await call('POST', '/auth/start', { body: { address: owner.address } });
    const moved = b2.message.replaceAll('rovix.test', 'evil.test');
    expect((await call('POST', '/auth/finish', { body: { message: moved, signature: await owner.signMessage({ message: moved }) } })).status).toBe(401);
    session = await signIn(owner); providerSession = await signIn(providerOwner);
    expect((await call('GET', '/me', { session })).body).toMatchObject({ wallet: owner.address, account: null });
    expect((await call('GET', '/me')).status).toBe(401);
    expect((await call('POST', '/api-keys', { session, headers: { origin: 'https://evil.test' }, body: { name: 'x', scopes: ['read'] } })).status).toBe(403);
  });

  it('opens an account, sees the deposit, and matches the chain', async () => {
    account = await openAccount(c, d, owner, usd(1000));
    const r = await call('POST', '/account/sync', { session, body: {} });
    expect(r.body.account).toBe(account);
    const o = await overview();
    expect(o.totals).toMatchObject({ funded: usd(1000).toString(), free: usd(1000).toString(), inAccount: usd(1000).toString() });
    expect(await reconciled()).toBe(true);
  });

  it('counts a deposit once however often it syncs', async () => {
    await Promise.all(Array.from({ length: 6 }, () => call('POST', '/account/sync', { session, body: {} })));
    expect((await overview()).totals.funded).toBe(usd(1000).toString());
  });

  it('adds an agent with limits from the chain', async () => {
    await own('createAgent', [agentAddr, limits(20, 60, 200), usd(300), []]);
    const { agents } = (await call('GET', '/agents', { session })).body;
    expect(agents).toHaveLength(1);
    expect(agents[0]).toMatchObject({ number: '1', signer: agentAddr, status: 'active', allocated: usd(300).toString(), limits: { perPayment: usd(20).toString(), daily: usd(60).toString() } });
    const p = await call('PATCH', `/agents/${agents[0].id}`, { session, body: { name: 'Research', purpose: 'Reads papers' } });
    expect(p.body.agent.name).toBe('Research');
    agent = new Rovix({ account, agentId: 1, privateKey: agentKey, apiUrl: origin, fetch: api });
    expect(await agent.status()).toMatchObject({ name: 'Research', leftToday: usd(60).toString() });
  });

  it('sets up a provider with services', async () => {
    await call('PUT', '/provider', { session: providerSession, body: { name: 'Data Co', payout, website: 'https://data.example' } });
    const { body: k } = await call('POST', '/api-keys', { session: providerSession, body: { name: 'server', scopes: ['provider'] } });
    providerKey = k.secret; expect(providerKey).toMatch(/^rvx_test_/);
    for (const [name, category, pricing, price] of [['Search', 'research', 'fixed', usd(0.05)], ['Tokens', 'models', 'metered', 3n]] as const)
      svc[name] = (await call('POST', '/provider/services', { key: providerKey, body: { name, category, pricing, unitPrice: price.toString(), unit: pricing === 'metered' ? 'token' : 'request' } })).body.service;
    expect((await call('GET', '/services')).body.services).toHaveLength(2);
    readKey = (await call('POST', '/api-keys', { session, body: { name: 'dash', scopes: ['read'] } })).body.secret;
    expect((await call('GET', '/account', { key: readKey })).status).toBe(200);
    expect((await call('POST', '/payment-requests', { key: readKey, body: { serviceId: svc.Search.id } })).body.error.code).toBe('missing_scope');
    expect((await call('PATCH', '/agents/x', { key: readKey, body: {} })).body.error.code).toBe('sign_in_required');
  });
});

describe('paying from the account', () => {
  it('pays a provider on chain and returns a receipt anyone can check', async () => {
    const request = await new RovixProvider({ apiKey: providerKey, serviceId: svc.Search.id, apiUrl: origin, fetch: api }).createRequest();
    const p = await agent.pay({ requestId: request.id }, { rail: 'account' });
    expect(p.status).toBe('settled'); expect(p.amount).toBe(usd(0.05).toString()); expect(p.fee).toBe('750');
    expect(await usdc(payout)).toBe(usd(0.05)); expect(await usdc(d.revenue)).toBe(750n);
    const health = (await call('GET', '/health')).body;
    expect(health.ok).toBe(true); expect(health.operator).toMatchObject({ allowed: true, low: false }); expect(health.operator).not.toHaveProperty('gas');
    expect(await verifyReceipt(p.receipt, health.receiptSigner)).toBe(true);
    expect(await verifyReceipt({ ...p.receipt, amount: '1' }, health.receiptSigner)).toBe(false);
    expect(await verifyReceipt(p.receipt, owner.address)).toBe(false);
    expect((await call('GET', `/payment-requests/${request.id}`)).body.request).toMatchObject({ status: 'paid', paymentId: p.id });
    expect(await code(agent.pay({ requestId: request.id }))).toBe('request_paid');
    expect(await reconciled()).toBe(true);
  });

  it('explains a refusal, and moves nothing', async () => {
    const before = (await overview()).totals;
    const to = user(5).address;
    expect(await code(agent.pay({ payee: to, amount: usd(19.9) }, { rail: 'account' }))).toBe('over_payment_limit');
    expect(await code(agent.pay({ payee: to, amount: usd(0.1) }, { rail: 'account', maxTotal: 5n }))).toBe('over_max_total');
    const sid = (await call('GET', '/agents', { session })).body.agents[0].id;
    await call('PATCH', `/agents/${sid}`, { session, body: { held: true } });
    expect(await code(agent.pay({ payee: to, amount: usd(1) }, { rail: 'account' }))).toBe('agent_suspended');
    await call('PATCH', `/agents/${sid}`, { session, body: { held: false, categories: ['models'] } });
    const r = await new RovixProvider({ apiKey: providerKey, serviceId: svc.Search.id, apiUrl: origin, fetch: api }).createRequest();
    expect(await code(agent.pay({ requestId: r.id }, { rail: 'account' }))).toBe('category_not_allowed');
    expect(await code(agent.pay({ payee: to, amount: usd(1) }, { rail: 'account' }))).toBe('category_not_allowed');
    await call('PATCH', `/agents/${sid}`, { session, body: { categories: null } });
    expect((await overview()).totals).toEqual(before);
  });

  it('sends payments too small for their own transaction to credits', async () => {
    expect(await code(agent.pay({ payee: user(5).address, amount: usd(0.049999) }, { rail: 'account' }))).toBe('below_minimum');
    const id = (await call('GET', '/agents', { session })).body.agents[0].id, q = (await db()).query, a = account.toLowerCase();
    await q(`insert into payments (id, rail, account, agent_id, signer, payee, amount, fee, max_fee, ref, status, created_at) select 'pay_fill' || i, 'account', $1, $2, '0x', '0x', 60000, 0, 0, '0x', 'failed', now() from generate_series(1, 200) i`, [a, id]);
    expect(await code(agent.pay({ payee: user(5).address, amount: usd(0.1) }, { rail: 'account' }))).toBe('use_credits');
    expect((await agent.quote({ payee: user(5).address, amount: usd(0.2) })).allowed).toBe(true);
    await q("delete from payments where id like 'pay_fill%'");
  });

  it('refuses stale, forged and borrowed request signatures', async () => {
    const k = privateKeyToAccount(agentKey), other = privateKeyToAccount(generatePrivateKey());
    const h = async (key: typeof k, ts: number, path = '/api/v1/agent') => ({ 'x-rovix-account': account, 'x-rovix-agent': '1', 'x-rovix-timestamp': String(ts), 'x-rovix-signature': await key.signMessage({ message: requestMessage('GET', path, '', String(ts)) }) });
    const now = Math.floor(Date.now() / 1000);
    expect((await call('GET', '/agent', { headers: await h(k, now) })).status).toBe(200);
    expect((await call('GET', '/agent', { headers: await h(k, now - 200) })).body.error.code).toBe('stale_signature');
    expect((await call('GET', '/agent', { headers: await h(other, now) })).body.error.code).toBe('bad_signature');
    expect((await call('GET', '/agent/payments', { headers: await h(k, now) })).body.error.code).toBe('bad_signature');
    expect((await call('GET', '/agent')).body.error.code).toBe('signature_required');
  });

  it('charges once for the same idempotency key, even when sent ten times at once', async () => {
    const to = user(6).address, results = await Promise.all(Array.from({ length: 10 }, () => agent.pay({ payee: to, amount: usd(2) }, { rail: 'account', idempotencyKey: 'same-order' })));
    expect(new Set(results.map((r) => r.id)).size).toBe(1);
    expect(await usdc(to)).toBe(usd(2));
    expect(await code(agent.pay({ payee: to, amount: usd(3) }, { rail: 'account', idempotencyKey: 'same-order' }))).toBe('idempotency_conflict');
  });

  it('never lets concurrent payments pass the daily budget', async () => {
    const to = user(7).address, results = await Promise.allSettled(Array.from({ length: 14 }, () => agent.pay({ payee: to, amount: usd(6) }, { rail: 'account' })));
    const ok = results.filter((r) => r.status === 'fulfilled').length;
    // $60 a day, about $2.08 already spent, $6.09 each: nine fit.
    expect(ok).toBe(9); expect(await usdc(to)).toBe(usd(54));
    for (const r of results) if (r.status === 'rejected') expect(['over_daily_budget', 'funds_reserved']).toContain(r.reason.code);
    const s = await agent.status(); expect(BigInt(s.spentToday) <= usd(60)).toBe(true); expect(s.reserved).toBe('0');
    expect(await reconciled()).toBe(true);
  });

  it('gives the money back when the chain refuses, and says why', async () => {
    await own('setLimits', [1n, limits(100, 500, 1000)]);
    const to = user(8).address, before = await agent.status();
    await c.write(d.admin, d.usdc, TestUSDC.abi, 'setBlocked', [to, true]);
    expect(await code(agent.pay({ payee: to, amount: usd(1) }, { rail: 'account' }))).toBe('transfer_refused');
    // The owner tightens a limit on chain that Rovix has not seen yet. The contract still wins.
    await c.write(owner, account, A, 'setLimits', [1n, limits(1, 500, 1000)]);
    expect(await code(agent.pay({ payee: user(5).address, amount: usd(5) }, { rail: 'account' }))).toMatch(/over_per_payment_limit|over_payment_limit/);
    await own('setLimits', [1n, limits(100, 500, 1000)]);
    const after = await agent.status(); expect(after.available).toBe(before.available); expect(after.reserved).toBe('0');
    expect(await reconciled()).toBe(true);
  });

  it('records a payment settled without Rovix', async () => {
    const key = privateKeyToAccount(agentKey), amount = usd(1), m = { agentId: 1n, payee: user(9).address, amount, maxFee: usd(0.015), nonce: 777n, deadline: BigInt(Math.floor(Date.now() / 1000) + 3600), ref: zeroHash as Hex };
    await c.write(user(10), account, A, 'pay', [m, 0n, await key.signTypedData(paymentTypedData(31337, account, m))]);
    await call('POST', '/account/sync', { session, body: {} });
    const p = (await call('GET', '/payments', { session })).body.payments[0];
    expect(p).toMatchObject({ direct: true, status: 'settled', amount: amount.toString() }); expect(p.receiptId).toMatch(/^rct_/);
    expect(await reconciled()).toBe(true);
  });

  it('keeps the books straight when the owner cuts an allocation mid-payment', async () => {
    const key = privateKeyToAccount(agentKey), q = await agent.quote({ payee: user(9).address, amount: usd(50) });
    const nonce = 4242n, deadline = Math.floor(Date.now() / 1000) + 600;
    const signature = await key.signTypedData(paymentTypedData(31337, account, { agentId: 1n, payee: q.payee, amount: usd(50), maxFee: BigInt(q.fee), nonce, deadline: BigInt(deadline), ref: zeroHash }));
    const { authorize } = await import('@/server/payments'); const id = (await call('GET', '/agents', { session })).body.agents[0].id;
    const { payment } = await authorize(id, { rail: 'account', payee: q.payee, amount: usd(50).toString(), maxFee: q.fee, nonce: nonce.toString(), deadline, signature });
    expect((await agent.status()).reserved).toBe(usd(50.75).toString());
    await own('setAllocation', [1n, usd(20)]);
    const done = await agent.payment(payment.id); expect(done.status).toBe('failed'); expect(done.failure!.code).toBe('over_allocation');
    const s = await agent.status(); expect(s.allocated).toBe(usd(20).toString()); expect(s.reserved).toBe('0');
    expect(await reconciled()).toBe(true);
    await own('setAllocation', [1n, usd(200)]);
  });
});

describe('credits', () => {
  it('issues, allocates and redeems against the reserve', async () => {
    await own('buyCredits', [usd(100)]); await own('allocateCredits', [1n, usd(60)]); await own('redeemCredits', [usd(10)]);
    const t = (await overview()).totals;
    expect(t.creditsFree).toBe(usd(30).toString()); expect(t.creditsWithAgents).toBe(usd(60).toString());
    expect(await c.read(d.reserve, R, 'backing')).toEqual([usd(90), usd(90)]);
    expect(await reconciled()).toBe(true);
  });

  it('takes 40 small payments at once with no chain transaction, then settles them in one', async () => {
    const block = await c.pub.getBlockNumber({ cacheTime: 0 }), p = new RovixProvider({ apiKey: providerKey, serviceId: svc.Tokens.id, apiUrl: origin, fetch: api });
    const paid = await Promise.all(Array.from({ length: 40 }, async (_, i) => agent.pay({ requestId: (await p.createRequest({ quantity: 1000 + i })).id }, { rail: 'credits' })));
    expect(paid.every((x) => x.status === 'accepted' && x.receipt)).toBe(true);
    expect(await c.pub.getBlockNumber({ cacheTime: 0 })).toBe(block);
    const total = paid.reduce((s, x) => s + BigInt(x.amount), 0n), fees = paid.reduce((s, x) => s + BigInt(x.fee), 0n), before = await usdc(payout);
    expect((await call('GET', '/provider', { key: providerKey })).body.totals.waiting).toBe(total.toString());
    const r = await call('POST', '/provider/collect', { key: providerKey, body: {} });
    expect(r.body).toEqual({ collected: 1, waiting: '0' });
    expect((await usdc(payout)) - before).toBe(total);
    expect((await call('GET', '/payments?status=accepted', { session })).body.payments).toHaveLength(0);
    const [held, owed] = await c.read<[bigint, bigint]>(d.reserve, R, 'backing'); expect(held).toBe(owed); expect(owed).toBe(usd(90) - total - fees);
    expect(await reconciled()).toBe(true);
  }, 90_000);

  it('refunds a credit payment and charges the right running total next time', async () => {
    const p = new RovixProvider({ apiKey: providerKey, serviceId: svc.Search.id, apiUrl: origin, fetch: api });
    const before = (await agent.status()).credits, paid = await agent.pay({ requestId: (await p.createRequest()).id }, { rail: 'credits' });
    expect((await p.refund({ paymentId: paid.id })).refund).toMatchObject({ amount: usd(0.05).toString(), fee: '750' });
    expect((await agent.status()).credits).toBe(before);
    expect(await code(p.refund({ paymentId: paid.id }))).toBe('not_refundable');
    expect(await code(p.acceptReceipt(paid.receipt.id))).toBe('refunded');
    const b = await usdc(payout);
    await agent.pay({ requestId: (await p.createRequest()).id }, { rail: 'credits' });
    await call('POST', '/provider/collect', { key: providerKey, body: {} });
    expect((await usdc(payout)) - b).toBe(usd(0.05));
    expect(await reconciled()).toBe(true);
  });

  it('collects what providers are owed as soon as an owner asks for credits back', async () => {
    const p = new RovixProvider({ apiKey: providerKey, serviceId: svc.Search.id, apiUrl: origin, fetch: api });
    await agent.pay({ requestId: (await p.createRequest()).id }, { rail: 'credits' });
    const left = BigInt((await agent.status()).credits);
    await own('requestCreditRelease', [agentAddr, left]);
    expect(await code(agent.pay({ requestId: (await p.createRequest()).id }, { rail: 'credits' }))).toMatch(/funds_reserved|insufficient_funds/);
    expect(await runJobs()).toMatchObject({ settle: 'done', collect: 1, reserve: true, accounts: { mismatched: 0 } });
    expect((await call('GET', '/provider', { key: providerKey })).body.totals.waiting).toBe('0');
    expect(await reconciled()).toBe(true);
  });

  it('refuses a forged running total', async () => {
    const p = new RovixProvider({ apiKey: providerKey, serviceId: svc.Search.id, apiUrl: origin, fetch: api }), r = await p.createRequest();
    const id = (await call('GET', '/agents', { session })).body.agents[0].id, { authorize } = await import('@/server/payments');
    await (await db()).query('delete from credit_releases');
    const q = await agent.quote({ requestId: r.id }, 'credits');
    const bad = await privateKeyToAccount(generatePrivateKey()).signTypedData(voucherTypedData(31337, d.reserve, { holder: account, signer: agentAddr, payee: q.payee, amount: BigInt(q.sign.amount), fee: BigInt(q.sign.fee) }));
    expect(await code(authorize(id, { rail: 'credits', requestId: r.id, voucher: { amount: q.sign.amount, fee: q.sign.fee }, signature: bad }))).toBe('bad_signature');
    expect(await code(authorize(id, { rail: 'credits', requestId: r.id, voucher: { amount: '1', fee: '0' }, signature: bad }))).toBe('voucher_out_of_date');
  });
});

describe('selling to agents', () => {
  it('runs the full 402 loop: ask, pay, deliver, and only once', async () => {
    const provider = new RovixProvider({ apiKey: providerKey, serviceId: svc.Tokens.id, apiUrl: origin, fetch: api });
    let delivered = 0;
    const app = provider.protect(async () => { delivered++; return Response.json({ answer: 42 }); }, (req) => ({ quantity: Number(new URL(req.url).searchParams.get('n')) }));
    let used: Headers | undefined;
    const world: typeof fetch = async (i, init) => { const req = new Request(i as any, init); if (req.url.startsWith('http://shop')) { if (req.headers.has('payment-signature')) used = req.headers; return app(req); } return handle(req); };
    const a = new Rovix({ account, agentId: 1, privateKey: agentKey, apiUrl: origin, fetch: world });
    const res = await a.fetch('http://shop.test/ask?n=5000', {}, { maxTotal: usd(0.1) });
    expect(res.status).toBe(200); expect(await res.json()).toEqual({ answer: 42 }); expect(res.headers.get('payment-response')).toBeTruthy(); expect(delivered).toBe(1);
    expect((await world('http://shop.test/ask?n=5000', { headers: used })).status).toBe(402); expect(delivered).toBe(1);
    expect(await code(a.fetch('http://shop.test/ask?n=5000', {}, { maxTotal: 10n }))).toBe('over_max_total');
    // A receipt for one token does not buy a million.
    const small = await a.pay({ requestId: (await provider.createRequest({ quantity: 1 })).id });
    const h = { 'payment-signature': btoa(JSON.stringify({ payload: { receiptId: small.receipt.id } })) };
    expect((await world('http://shop.test/ask?n=1000000', { headers: h })).status).toBe(402); expect(delivered).toBe(1);
  });

  it('pays a standard x402 service that has never heard of Rovix', async () => {
    const shop = user(11).address; let price = 250_000n, behind = 0; const sent: any[] = [];
    const x402: typeof fetch = async (i, init) => {
      const req = new Request(i as any, init); if (!req.url.startsWith('http://x402')) return handle(req);
      const need = { x402Version: 2, resource: { url: req.url }, extensions: { bazaar: { info: { input: { type: 'http', method: 'GET' } } } }, accepts: [{ scheme: 'exact', network: 'eip155:31337', amount: '1', asset: shop, payTo: shop, maxTimeoutSeconds: 60, extra: { name: 'Other', version: '1' } }, { scheme: 'exact', network: 'eip155:31337', amount: price.toString(), asset: d.usdc, payTo: shop, maxTimeoutSeconds: 60, extra: { name: 'USDC', version: '2' } }] };
      const h = req.headers.get('payment-signature');
      if (!h) return new Response('{}', { status: 402, headers: { 'payment-required': btoa(JSON.stringify(need)) } });
      const said = JSON.parse(atob(h)), { payload: { authorization: z, signature } } = said; sent.push(said);
      if (behind-- > 0) return new Response('{}', { status: 402, headers: { 'payment-required': btoa(JSON.stringify({ ...need, error: 'insufficient_funds' })) } });
      await c.write(user(12), d.usdc, TestUSDC.abi, 'transferWithAuthorization', [z.from, z.to, BigInt(z.value), BigInt(z.validAfter), BigInt(z.validBefore), z.nonce, signature]);
      return Response.json({ ok: true });
    };
    const a = new Rovix({ account, agentId: 1, privateKey: agentKey, apiUrl: origin, fetch: x402 });
    expect(await code(a.fetch('http://x402.test/data'))).toBe('exact_not_enabled');
    expect((await a.fetch('http://x402.test/data', {}, { allowExact: true })).status).toBe(200);
    expect(await usdc(shop)).toBe(usd(0.25)); expect(await usdc(agentAddr)).toBe(0n);
    expect(sent[0].extensions.bazaar.info.input.method).toBe('GET'); expect(sent[0].accepted.asset).toBe(d.usdc);
    // Under the minimum: draw once, then spend what is left without another draw.
    price = 10_000n; const drawn = async () => BigInt((await agent.status()).payments);
    const before = await drawn(); for (let i = 0; i < 5; i++) expect((await a.fetch('http://x402.test/data', {}, { allowExact: true })).status).toBe(200);
    expect(await drawn()).toBe(before + 1n); expect(await usdc(agentAddr)).toBe(0n); expect(await usdc(shop)).toBe(usd(0.3));
    // A service that has not seen the draw yet is asked again with the same signed payment.
    price = 60_000n; behind = 1; sent.length = 0;
    expect((await a.fetch('http://x402.test/data', {}, { allowExact: true })).status).toBe(200);
    expect(sent).toHaveLength(2); expect(sent[0]).toEqual(sent[1]); expect(await usdc(shop)).toBe(usd(0.36));
  });

  it('confirms an on-chain refund and refuses to count it twice', async () => {
    const p = new RovixProvider({ apiKey: providerKey, serviceId: svc.Search.id, apiUrl: origin, fetch: api });
    const paid = await agent.pay({ requestId: (await p.createRequest()).id }, { rail: 'account' });
    expect(await code(p.refund({ paymentId: paid.id }))).toBe('transfer_required');
    const t = await c.write(providerOwner, d.usdc, TestUSDC.abi, 'transfer', [account, usd(0.05)]);
    await p.refund({ paymentId: paid.id, txHash: t.transactionHash });
    expect((await call('GET', `/payments/${paid.id}`, { session })).body.payment.status).toBe('refunded');
    const again = await agent.pay({ requestId: (await p.createRequest()).id }, { rail: 'account' });
    expect(await code(p.refund({ paymentId: again.id, txHash: t.transactionHash }))).toBe('transfer_already_used');
    expect(await reconciled()).toBe(true);
  });
});

describe('real networks', () => {
  it('copes with providers that allow only small log queries', async () => {
    const { createServer } = await import('node:http'); let widest = 0, refused = 0;
    const proxy = createServer(async (req, res) => {
      let b = ''; for await (const x of req) b += x; const one = JSON.parse(b), list = Array.isArray(one) ? one : [one], out: any[] = [];
      for (const m of list) {
        const span = m.method === 'eth_getLogs' ? Number(BigInt(m.params[0].toBlock) - BigInt(m.params[0].fromBlock)) + 1 : 0;
        if (span > 10) { refused++; out.push({ jsonrpc: '2.0', id: m.id, error: { code: -32600, message: 'You can make eth_getLogs requests with up to a 10 block range.' } }); continue; }
        widest = Math.max(widest, span); out.push(await (await fetch(c.rpcUrl, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(m) })).json());
      }
      res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(Array.isArray(one) ? out : out[0]));
    });
    await new Promise<void>((ok) => proxy.listen(0, ok));
    const before = BigInt((await overview()).totals.funded);
    process.env.ROVIX_RPC_URL = `http://127.0.0.1:${(proxy.address() as any).port}`; resetEnv(); resetChain();
    await c.test.mine({ blocks: 60 }); await c.write(d.admin, d.usdc, TestUSDC.abi, 'mint', [account, usd(5)]); await c.test.mine({ blocks: 45 });
    await (await db()).query('delete from rate_limits'); await call('POST', '/account/sync', { session, body: {} });
    expect(BigInt((await overview()).totals.funded) - before).toBe(usd(5)); expect(refused).toBeGreaterThan(0); expect(widest).toBeLessThanOrEqual(10);
    process.env.ROVIX_RPC_URL = c.rpcUrl; resetEnv(); resetChain(); proxy.close();
    expect(await reconciled()).toBe(true);
  });
});

describe('from a web page', () => {
  it('treats signed out as an answer and opens only public reads to other sites', async () => {
    const hit = (path: string, headers: Record<string, string> = {}) => handle(new Request(`${origin}/api/v1${path}`, { headers }));
    const out = await hit('/session'); expect(out.status).toBe(200); expect((await out.json()).me).toBeNull(); expect(out.headers.get('access-control-allow-origin')).toBeNull();
    const inside = await call('GET', '/session', { session }); expect(inside.body.me.account.address.toLowerCase()).toBe(account.toLowerCase());
    expect((await hit('/assets')).headers.get('access-control-allow-origin')).toBe('*');
    expect((await hit('/me')).status).toBe(401);
  });
  it('says so when another site may read, and stays silent when it may not', async () => {
    const ask = (method: string, path: string) => handle(new Request(`${origin}/api/v1${path}`, { method, headers: { origin: 'https://elsewhere.example' } })), seen = (r: Response) => r.headers.get('access-control-allow-origin');
    for (const path of ['/transparency', '/assets', '/receipts/rct_none']) { const r = await ask('OPTIONS', path); expect(r.status).toBe(204); expect(seen(r)).toBe('*'); expect(r.headers.get('access-control-allow-methods')).toBe('GET, OPTIONS'); expect(r.headers.get('access-control-allow-credentials')).toBeNull(); }
    // An error on a public address can be read too, so nobody mistakes it for a blocked request.
    for (const path of ['/receipts/rct_none', '/nothing-here']) { const r = await ask('GET', path); expect(r.status).toBe(404); expect(seen(r)).toBe('*'); }
    // Everything about a person, an agent or a key stays closed, as does every way to change something.
    for (const path of ['/me', '/session', '/agent', '/agent/link', '/agent/payments', '/payments', '/api-keys', '/admin', '/auth/start', '/quotes', '/account/sync', '/sessions/end-all']) expect(seen(await ask('OPTIONS', path)), path).toBeNull();
    for (const [method, path] of [['POST', '/auth/start'], ['POST', '/assets'], ['DELETE', '/assets'], ['POST', '/nothing-here'], ['POST', '/api-keys'], ['DELETE', '/admin/problems/x'], ['POST', '/account/sync'], ['GET', '/session']]) expect(seen(await ask(method, path)), `${method} ${path}`).toBeNull();
    // Being told to sign in is readable, and holds nothing else. An agent's own answers still are not.
    for (const path of ['/me', '/admin', '/agent/link', '/agent', '/payments']) { const r = await ask('GET', path); expect(r.status, path).toBe(401); expect(seen(r), path).toBe('*'); expect(r.headers.get('access-control-allow-credentials')).toBeNull(); expect(Object.keys((await r.json()).error).sort(), path).toEqual(['code', 'message']); }
  });
});

describe('an agent that makes its own key', () => {
  it('connects by link, keeps its key to itself, and is told nothing about anyone else', async () => {
    const { connect } = await import('@rovix/sdk/node'), { linkCode } = await import('@rovix/sdk'), { mkdtempSync, readFileSync, statSync } = await import('node:fs');
    const file = `${mkdtempSync('/tmp/rovix-link-')}/agent.json`, opts = { apiUrl: origin, name: 'Linked one', file, wait: false, fetch: api };
    const first = await connect(opts).catch((e) => e); expect(first.code).toBe('not_connected');
    const signer = new URL(first.detail.link).searchParams.get('connect') as Address; expect(first.message).toContain(linkCode(signer));
    expect((await connect(opts).catch((e) => e)).detail.link).toBe(first.detail.link); // the same key, not a new one each time
    expect(statSync(file).mode & 0o777).toBe(0o600);
    await c.write(owner, account, A, 'createAgent', [signer, { perPayment: usd(1), daily: usd(2), monthly: usd(3), approvedPayeesOnly: false, modelsDaily: 0n }, 0n, []]); await (await db()).query('delete from rate_limits'); await call('POST', '/account/sync', { session, body: {} });
    const linked = await connect(opts); expect(linked.account.toLowerCase()).toBe(account.toLowerCase()); expect((await linked.status()).limits.perPayment).toBe(usd(1).toString());
    expect(JSON.parse(readFileSync(file, 'utf8')).agentId).toBe(linked.agentId);
    const raw = (headers: Record<string, string>) => handle(new Request(`${origin}/api/v1/agent/link`, { headers }));
    const ts = String(Math.floor(Date.now() / 1000)), forged = await user(9).signMessage({ message: `anything` });
    expect((await raw({ 'x-rovix-signer': signer, 'x-rovix-timestamp': ts, 'x-rovix-signature': forged })).status).toBe(401); expect((await raw({ 'x-rovix-signer': signer, 'x-rovix-timestamp': 'soon', 'x-rovix-signature': forged })).status).toBe(400);
    for (const h of [{}, { 'x-rovix-signer': signer }] as Record<string, string>[]) { const r = await raw(h); expect(r.status).toBe(401); expect((await r.json()).error.code).toBe('signature_required'); }
  });
});

describe('unreliable networks', () => {
  /** An endpoint that passes everything through except what `twist` changes. */
  const endpoint = async (twist: (m: any, real: any) => any) => {
    const { createServer } = await import('node:http'); let asked = 0;
    const server = createServer(async (req, res) => {
      let b = ''; for await (const x of req) b += x; const one = JSON.parse(b), list = Array.isArray(one) ? one : [one], out: any[] = [];
      for (const m of list) { if (m.method === 'eth_getLogs') asked++; const real = await (await fetch(c.rpcUrl, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(m) })).json(); out.push(twist(m, real) ?? real); }
      res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(Array.isArray(one) ? out : out[0]));
    });
    await new Promise<void>((ok) => server.listen(0, ok));
    return { url: `http://127.0.0.1:${(server.address() as any).port}`, asked: () => asked, close: () => server.close() };
  };
  const funded = async () => BigInt((await overview()).totals.funded), resync = async () => { await (await db()).query('delete from rate_limits'); return call('POST', '/account/sync', { session, body: {} }); };
  const using = async (own: string, spare: string[], fn: () => Promise<void>) => {
    const { NETWORKS } = await import('@/lib/network'); NETWORKS[31337].logUrls = spare.map((u) => [u, 1000]); process.env.ROVIX_RPC_URL = own; resetEnv(); resetChain();
    try { await fn(); } finally { NETWORKS[31337].logUrls = []; process.env.ROVIX_RPC_URL = c.rpcUrl; resetEnv(); resetChain(); }
  };
  const mint = () => c.write(d.admin, d.usdc, TestUSDC.abi, 'mint', [account, usd(1)]);

  it('reads events elsewhere when its endpoint refuses, as the public one on Base does', async () => {
    const shut = await endpoint((m) => m.method === 'eth_getLogs' ? { jsonrpc: '2.0', id: m.id, error: { code: -32011, message: 'request limit reached' } } : null), spare = await endpoint(() => null), before = await funded();
    await using(shut.url, [spare.url], async () => { await mint(); expect((await resync()).status).toBe(200); expect(await funded() - before).toBe(usd(1)); const h = (await call('GET', '/health')).body; expect(h.events).toBe(true); expect(h.connection).toBe('working'); expect(JSON.stringify(h)).not.toContain(shut.url); });
    expect(shut.asked()).toBeGreaterThan(0); expect(spare.asked()).toBeGreaterThan(0); shut.close(); spare.close(); expect(await reconciled()).toBe(true);
  });
  it('does not take "not seen yet" for "nothing happened"', async () => {
    const behind = await endpoint((m, real) => m.method === 'eth_blockNumber' ? { ...real, result: '0x1' } : m.method === 'eth_getLogs' ? { ...real, result: [] } : null), before = await funded();
    // Its own endpoint answers the plain head query truthfully here, so only the log source lags.
    await mint(); await using(c.rpcUrl, [], async () => { await resync(); }); expect(await funded() - before).toBe(usd(1));
    const good = await endpoint((m) => m.method === 'eth_getLogs' ? { jsonrpc: '2.0', id: m.id, error: { code: -32011, message: 'request limit reached' } } : null);
    await using(good.url, [behind.url], async () => { await mint(); const r = await resync(); expect(r.status).toBe(503); expect(r.body.error.code).toBe('network_busy'); });
    expect(await funded() - before).toBe(usd(1)); await resync(); expect(await funded() - before).toBe(usd(2)); behind.close(); good.close(); expect(await reconciled()).toBe(true);
  }, 40_000);
  it('refuses a deposit that only the log source has heard of', async () => {
    const shut = await endpoint((m) => m.method === 'eth_getLogs' ? { jsonrpc: '2.0', id: m.id, error: { code: -32011, message: 'request limit reached' } } : null), before = await funded();
    const liar = await endpoint((m, real) => m.method === 'eth_getLogs' && real.result?.length ? { ...real, result: real.result.map((l: any) => ({ ...l, data: `0x${usd(1_000_000).toString(16).padStart(64, '0')}` })) } : null);
    await using(shut.url, [liar.url], async () => { await mint(); expect((await resync()).status).toBe(503); });
    expect(await funded()).toBe(before); await resync(); expect(await funded() - before).toBe(usd(1)); shut.close(); liar.close(); expect(await reconciled()).toBe(true);
  }, 40_000);
});

describe('keeping it honest', () => {
  it('anchors receipts on chain with working proofs', async () => {
    await runJobs(); await (await import('@/server/payments')).anchorReceipts(); // Jobs seal once an hour, and this hour's seal is done.
    const rows = (await call('GET', '/payments?limit=5&status=settled', { session })).body.payments;
    for (const p of rows) {
      const r = (await call('GET', `/receipts/${p.receiptId}`)).body;
      expect(verifyProof(receiptLeaf(r.receipt.hash), r.anchor.proof, r.anchor.root)).toBe(true);
      expect(await c.pub.readContract({ address: d.settlement, abi: (await import('../contracts/abi')).RovixSettlementAbi, functionName: 'verifyReceipt', args: [BigInt(r.anchor.batch), receiptLeaf(r.receipt.hash), r.anchor.proof] })).toBe(true);
    }
  });

  it('has a ledger that cannot be edited, unbalanced or overdrawn', async () => {
    const q = (await db()).query;
    await expect(q('update ledger_lines set amount = 1')).rejects.toThrow(/append only/);
    await expect(q('delete from ledger_entries')).rejects.toThrow(/append only/);
    await expect((await db()).tx(async (t) => { const [e] = await t("insert into ledger_entries (type) values ('deposit') returning id"); await t("insert into ledger_lines values ($1, 'reserve', 5)", [e.id]); })).rejects.toThrow(/does not balance/);
    await expect((await db()).tx((t) => post(t, { type: 'withdrawal', account: account.toLowerCase(), moves: [[`free:${account.toLowerCase()}`, `vault:${account.toLowerCase()}`, usd(1e6)]] }))).rejects.toThrow(/never_past_zero/);
    const [{ s }] = await q('select coalesce(sum(balance),0)::text as s from ledger_accounts'); expect(s).toBe('0');
  });

  it('puts an account on hold when the books and the chain disagree, and lifts it when they agree', async () => {
    const k = account.toLowerCase(), move = (a: string, b: string) => { return (async () => (await db()).tx((t) => post(t, { type: 'deposit', account: k, moves: [[a, b, 1n]] })))(); };
    await move(`vault:${k}`, `free:${k}`);
    expect(await reconciled()).toBe(false);
    expect(await code(agent.pay({ payee: user(5).address, amount: usd(1) }, { rail: 'account' }))).toBe('account_on_hold');
    await move(`free:${k}`, `vault:${k}`);
    expect(await reconciled()).toBe(true);
    expect((await agent.pay({ payee: user(5).address, amount: usd(1) }, { rail: 'account' })).status).toBe('settled');
  });

  it('finishes a settlement that was interrupted after sending', async () => {
    const q = (await db()).query, p = await agent.pay({ payee: user(5).address, amount: usd(1) }, { rail: 'account' });
    const [t] = await q("select hash from settlement_txs where kind = 'payments' order by created_at desc limit 1");
    await q("update settlement_txs set status = 'sent' where hash = $1", [t.hash]);
    await runJobs();
    expect((await q('select status from settlement_txs where hash = $1', [t.hash]))[0].status).toBe('mined');
    expect((await agent.payment(p.id)).status).toBe('settled'); expect(await reconciled()).toBe(true);
  });

  it('reports income that matches what the revenue contract received', async () => {
    const t = (await call('GET', '/transparency')).body;
    expect(BigInt(t.revenue.total)).toBe(await usdc(d.revenue)); expect(t.revenue.redemptions).toBe(usd(0.2).toString());
    expect(t.reserve.held).toBe(t.reserve.owed);
  });

  it('exports payments without letting a name run as a formula', async () => {
    const id = (await call('GET', '/agents', { session })).body.agents[0].id;
    await call('PATCH', `/agents/${id}`, { session, body: { name: '=HYPERLINK("x")' } });
    const { res } = await call('GET', '/payments/export', { key: readKey });
    expect(await res.text()).toContain(`"'=HYPERLINK(""x"")"`);
  });

  it('keeps one customer out of another customer\'s records', async () => {
    const mine = (await call('GET', '/payments', { session })).body.payments[0];
    await openAccount(c, d, providerOwner, 0n); await call('POST', '/account/sync', { session: providerSession, body: {} });
    expect((await call('GET', `/payments/${mine.id}`, { session: providerSession })).status).toBe(404);
    expect((await call('GET', `/agents/${mine.agentId}`, { session: providerSession })).status).toBe(404);
    expect((await call('PATCH', `/agents/${mine.agentId}`, { session: providerSession, body: { held: true } })).status).toBe(404);
  });

  it('gives holders a lower fee only for tokens held a full day', async () => {
    const { TestToken } = await import('../contracts/abi/test'), { feeBpsFor, holdingOf, recordHoldings } = await import('@/server/fees');
    const token = await c.deploy(d.admin, TestToken.abi, TestToken.bytecode, ['T', 'T']), wallet = user(14).address.toLowerCase(), q = (await db()).query;
    Object.assign(process.env, { ROVIX_TOKEN_ADDRESS: token, ROVIX_FEE_TIERS: '1000:100,10000:50,100000:0' }); resetEnv();
    const snap = (hours: number, whole: number) => q("insert into token_snapshots (wallet, taken_at, balance) values ($1, now() - make_interval(hours => $2), $3)", [wallet, hours, (BigInt(whole) * 10n ** 18n).toString()]);
    await c.write(d.admin, token, TestToken.abi, 'mint', [user(14).address, 20_000n * 10n ** 18n]);
    for (let i = 0; i < 20; i++) expect(await feeBpsFor(q, wallet)).toBe(150); // Bought just now.
    await snap(0, 20_000); await snap(23, 20_000); expect(await feeBpsFor(q, wallet)).toBe(150); // Not a full day yet.
    await snap(25, 20_000); expect(await feeBpsFor(q, wallet)).toBe(50);
    await snap(12, 1_500); expect(await feeBpsFor(q, wallet)).toBe(100); // Dipped during the day.
    await snap(6, 0); expect(await feeBpsFor(q, wallet)).toBe(150);
    // It says when the lower fee starts: a day after the first look since the balance was too low.
    const h = (await holdingOf(q, wallet))!; expect(h).toMatchObject({ bps: 150, held: 20_000, next: { bps: 50 } }); expect(Math.abs(h.next!.at.getTime() - Date.now() - 24 * 3600_000)).toBeLessThan(120_000);
    // Everyone with an account is looked at every hour, whether or not they come by, and not more often.
    const owners = (await q('select owner from accounts')).map((r) => r.owner as string); await q('delete from token_snapshots'); expect(await recordHoldings()).toBe(owners.length); expect(await recordHoldings()).toBe(0);
    await q("update token_snapshots set taken_at = now() - interval '1 hour'"); expect(await recordHoldings()).toBe(owners.length); expect((await q('select count(*)::int as n from token_snapshots'))[0].n).toBe(owners.length * 2);
    delete process.env.ROVIX_TOKEN_ADDRESS; delete process.env.ROVIX_FEE_TIERS; resetEnv();
  });

  it('moves everything to a new owner and signs the old one out', async () => {
    await own('transferOwnership', [user(13).address]);
    const r = await c.write(user(13), account, A, 'acceptOwnership'); void r;
    await call('POST', '/account/sync', { session: providerSession, body: {} });
    expect((await call('GET', '/me', { session })).status).toBe(401); expect((await call('GET', '/account', { key: readKey })).status).toBe(401);
    expect((await call('GET', '/me', { session: await signIn(user(13) as any) })).body.account.address).toBe(getAddress(account));
  });
  void keccak256; void P;
});
