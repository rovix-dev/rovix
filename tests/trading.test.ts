import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { toHex, type Address } from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { Rovix } from '@rovix/sdk';
import { startChain, deployProtocol, openAccount, user, usd, type Chain, type Deployment, RovixAccountAbi as A } from './chain';
import { backtest, decide, equity, newBook, roll, trade, type DeskLimits } from '@/lib/trading';
import { handle } from '@/server/api';
import { forgetPrices, recordValues, runPlans } from '@/server/trading';
import { closeDb, db } from '@/server/db';
import { resetEnv } from '@/server/env';
import { resetChain } from '@/server/chain';

const T = Date.parse('2026-12-10T12:00:00Z'), px = (n: number) => BigInt(Math.round(n * 1e8)), q = (feed: number, pool = feed, feePpm = 0) => ({ feed: px(feed), pool: px(pool), feePpm });
const L = (o: Partial<DeskLimits> = {}): DeskLimits => ({ perTrade: usd(1000), daily: usd(2000), slippageBps: 100, monthlyLossBps: 1000, ...o });
const closes = (prices: number[]) => prices.map((p, i) => ({ day: new Date(Date.parse('2026-08-01') + i * 86_400_000).toISOString().slice(0, 10), price: px(p) }));

describe('the rules of a desk', () => {
  it('a plan on a small desk buys the smallest amount there is, and never nothing', () => { const flat = Array.from({ length: 30 }, () => 100n * 10n ** 8n); for (const n of [5, 20, 99]) expect(decide('steady', 'ETH', flat, newBook(usd(n), Date.now()), L())).toMatchObject({ side: 'buy', usd: usd(1) }); expect(decide('steady', 'ETH', flat, newBook(usd(500), Date.now()), L())).toMatchObject({ usd: usd(5) }); });

  it('buys and sells at the pool price with its fee, and keeps count to the cent', () => {
    const b = newBook(usd(10_000), T), r = trade(b, L(), { market: 'ETH', side: 'buy', usd: usd(1000) }, q(2000, 2000, 3000), usd(10_000)); expect(r).toMatchObject({ ok: true, fill: { price: px(2006), usd: usd(1000) } });
    expect(b.cash).toBe(usd(9000)); expect(equity(b, () => px(2000))).toBeLessThan(usd(10_000)); expect(equity(b, () => px(2000))).toBeGreaterThan(usd(9996.9));
    const h = b.holdings.get('ETH')!, s = trade(b, L(), { market: 'ETH', side: 'sell', units: h.units }, q(1990), usd(9990)); expect(s.ok && s.fill.gain! < 0n).toBe(true); expect(b.holdings.size).toBe(0); expect(b.tradedToday).toBeLessThan(usd(2000));
  });
  it('refuses what any one limit does not allow, and changes nothing', () => {
    const b = newBook(usd(1500), T), code = (o: any, quote = q(100), l = L(), v = usd(1500), frozen = false) => { const before = JSON.stringify([b.cash.toString(), [...b.holdings].length]); const r = trade(b, l, { market: 'ETH', side: 'buy', ...o }, quote, v, frozen); if (!r.ok) expect(JSON.stringify([b.cash.toString(), [...b.holdings].length])).toBe(before); return r.ok ? 'ok' : r.code; };
    expect(code({ usd: usd(1001) })).toBe('over_trade_limit'); expect(code({ usd: 999_999n })).toBe('too_small'); expect(code({ usd: usd(10) }, q(100, 101.01))).toBe('price_too_far'); expect(code({ usd: usd(10) }, q(100, 99))).toBe('ok'); expect(code({ side: 'sell', units: 1n, usd: undefined })).toBe('too_small');
    expect(code({ usd: usd(10) }, q(100), L(), usd(1500), true)).toBe('desk_frozen'); expect(code({ usd: usd(1000) })).toBe('ok'); expect(code({ usd: usd(500) })).toBe('not_enough_cash'); expect(code({ usd: usd(400) }, q(100), L({ daily: usd(1200) }))).toBe('over_daily_limit'); expect(code({ side: 'sell', units: 5n * 10n ** 10n }, q(1))).toBe('not_enough_units');
  });
  it('stops buying at the month\u2019s loss limit, still sells, and starts again next month', () => {
    const b = newBook(usd(1000), T); trade(b, L(), { market: 'ETH', side: 'buy', usd: usd(500) }, q(100), usd(1000)); const v = () => equity(b, () => px(80)); expect(v()).toBe(usd(900));
    expect(trade(b, L(), { market: 'ETH', side: 'buy', usd: usd(10) }, q(80), v())).toMatchObject({ code: 'loss_stop' }); expect(trade(b, L(), { market: 'ETH', side: 'sell', units: px(1) }, q(80), v()).ok).toBe(true);
    roll(b, Date.parse('2027-01-01T00:00:00Z'), v); expect(b.monthStart).toBe(usd(900)); expect(b.tradedToday).toBe(0n); expect(trade(b, L(), { market: 'ETH', side: 'buy', usd: usd(10) }, q(80), v()).ok).toBe(true);
  });
  it('tests a plan on the past without seeing the future', () => {
    const up = backtest('steady', 'ETH', closes(Array.from({ length: 60 }, (_, i) => 100 + i)), usd(10_000), L(), 500); expect(up).toMatchObject({ days: 60, trades: 59, refused: 0, holdBps: 5900 }); expect(up.returnBps).toBeGreaterThan(0); expect(up.values).toHaveLength(60);
    // Flat, one crash on the last day. A plan that peeked would have sold before it.
    const crash = [...Array.from({ length: 40 }, (_, i) => 100 + i * 0.1), 50], t = backtest('trend', 'ETH', closes(crash), usd(10_000), L({ perTrade: usd(5000), daily: usd(5000) }), 0); expect(t.returnBps).toBeLessThan(-1000); expect(t.worstBps).toBeLessThan(-1000);
    const b = newBook(usd(10_000), T); expect(decide('dips', 'ETH', [...Array(19).fill(px(100)), px(93)], b, L())).toBeNull(); expect(decide('dips', 'ETH', [...Array(19).fill(px(100)), px(92)], b, L())).toEqual({ market: 'ETH', side: 'buy', usd: usd(1000) }); expect(decide('trend', 'ETH', [px(1)], b, L())).toBeNull();
    // Every plan, over a jagged year, never breaks a limit or loses count.
    let seed = 3; const jag = Array.from({ length: 365 }, () => { seed = (seed * 1103515245 + 12345) % 2147483648; return 50 + (seed % 1000) / 10; }); for (const plan of ['steady', 'dips', 'trend'] as const) { const r = backtest(plan, 'ETH', closes(jag), usd(5000), L({ monthlyLossBps: 5000 }), 3000); expect(r.trades).toBeGreaterThan(10); expect(r.end).toBeGreaterThan(0n); }
  });
});

describe('practice desks', () => {
  let c: Chain, d: Deployment, account: Address, session = '', id = '', desk = '', agent: Rovix; const owner = user(2), origin = 'http://rovix.test', key = generatePrivateKey();
  const call = async (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) => { const res = await handle(new Request(`${origin}/api/v1${path}`, { method, body: body === undefined ? undefined : JSON.stringify(body), headers: { cookie: `rovix_session=${session}`, ...headers } })); return { status: res.status, body: (await res.json()) as any, res }; };
  const prices = (o: Record<string, number[]>) => { process.env.ROVIX_LOCAL_PRICES = JSON.stringify(o); forgetPrices(); }, wavy = (last: number) => [...Array.from({ length: 60 }, (_, i) => 2000 + 100 * Math.sin(i / 5)), last];
  const plan = (o = {}) => ({ plan: 'agent', cash: usd(10_000).toString(), limits: { perTrade: usd(1000).toString(), daily: usd(2000).toString(), slippageBps: 100, monthlyLossBps: 1000 }, ...o });
  beforeAll(async () => {
    c = await startChain(); d = await deployProtocol(c); Object.assign(process.env, { NEXT_PUBLIC_ROVIX_CHAIN: '31337', NEXT_PUBLIC_ROVIX_PROTOCOL: d.protocol, ROVIX_RPC_URL: c.rpcUrl, ROVIX_OPERATOR_KEY: toHex(d.operator.getHdKey().privateKey!), DATABASE_URL: process.env.TEST_DATABASE_URL ?? 'memory:' }); resetEnv(); resetChain(); prices({ ETH: wavy(2000), NVDAc: wavy(150) });
    const s = (await call('POST', '/auth/start', { address: owner.address })).body.message, f = await call('POST', '/auth/finish', { message: s, signature: await owner.signMessage({ message: s }) }); session = /rovix_session=([^;]+)/.exec(f.res.headers.get('set-cookie')!)![1];
    account = await openAccount(c, d, owner, usd(20)); for (const k of [key, generatePrivateKey()]) await call('POST', '/account/sync', { txHash: (await c.write(owner, account, A, 'createAgent', [privateKeyToAccount(k).address, { perPayment: usd(5), daily: usd(5), monthly: usd(5), approvedPayeesOnly: false, modelsDaily: 0n }, 0n, []])).transactionHash });
    id = (await call('GET', '/agents')).body.agents[0].id; agent = new Rovix({ account, agentId: 1, privateKey: key, apiUrl: origin, fetch: async (i, init) => handle(new Request(i as any, init)) });
  });
  afterAll(async () => { await closeDb(); c?.stop(); delete process.env.ROVIX_LOCAL_PRICES; });

  it('lets an agent trade by itself, inside what its owner set', async () => {
    await expect(agent.desk()).rejects.toMatchObject({ code: 'no_desk' }); expect((await call('POST', '/trade/desks', { agentId: id, ...plan({ cash: '5' }) })).status).toBe(400); desk = (await call('POST', '/trade/desks', { agentId: id, ...plan() })).body.id; expect((await call('POST', '/trade/desks', { agentId: id, ...plan() })).status).toBe(409);
    const t = await agent.trade({ market: 'eth', side: 'buy', usd: usd(1000) }); expect(t).toMatchObject({ practice: true, market: 'ETH', usd: usd(1000).toString() });
    await expect(agent.trade({ market: 'ETH', side: 'buy', usd: usd(1001) })).rejects.toMatchObject({ code: 'over_trade_limit' }); await expect(agent.trade({ market: 'DOGE', side: 'buy', usd: usd(1) })).rejects.toMatchObject({ code: 'unknown_market' });
    const many = await Promise.all(Array.from({ length: 6 }, () => agent.trade({ market: 'NVDAc', side: 'buy', usd: usd(300) }).then(() => 1, () => 0))); expect(many.reduce((a: number, b) => a + b, 0)).toBe(3); // $1,000 of the $2,000 day was used.
    const v = await agent.desk(); expect(v.holdings).toHaveLength(2); expect(v.fills).toHaveLength(4); expect(BigInt(v.cash)).toBe(usd(8100)); expect((await call('GET', '/account')).body.totals.inAccount).toBe(usd(20).toString());
  });
  it('freezes at once, and keeps a public page only while its owner wants one', async () => {
    expect((await call('PATCH', `/trade/desks/${desk}`, { frozen: true })).status).toBe(200); await expect(agent.trade({ market: 'ETH', side: 'sell', units: 1_000_000n })).rejects.toMatchObject({ code: 'desk_frozen' }); await call('PATCH', `/trade/desks/${desk}`, { frozen: false });
    expect((await call('GET', `/trade/public/${desk}`)).status).toBe(404); await call('PATCH', `/trade/desks/${desk}`, { public: true }); const p = await call('GET', `/trade/public/${desk}`, undefined, { cookie: '' }); expect(p.body.name).toBeTruthy(); expect(JSON.stringify(p.body)).not.toContain(id); expect(JSON.stringify(p.body).toLowerCase()).not.toContain(account.toLowerCase().slice(2)); await call('PATCH', `/trade/desks/${desk}`, { public: false }); expect((await call('GET', `/trade/public/${desk}`)).status).toBe(404);
    expect((await call('PATCH', `/trade/desks/${desk}`, { frozen: true }, { cookie: '' })).status).toBe(401);
  });
  it('trips the loss stop on live prices', async () => {
    prices({ ETH: wavy(100), NVDAc: wavy(5) }); const v = (await call('GET', `/trade/desks/${desk}`)).body; expect(v.stopped).toBe(true); await (await db()).query('update trade_desks set traded_today = 0'); await expect(agent.trade({ market: 'ETH', side: 'buy', usd: usd(10) })).rejects.toMatchObject({ code: 'loss_stop' }); expect(await agent.trade({ market: 'ETH', side: 'sell', usd: undefined, units: BigInt(v.holdings.find((h: any) => h.market === 'ETH').units) })).toMatchObject({ side: 'sell' }); prices({ ETH: wavy(2000), NVDAc: wavy(150) });
  });
  it('runs a ready-made plan once a day, and starts over when asked', async () => {
    await call('PATCH', `/trade/desks/${desk}`, { close: true }); const x = (await call('POST', '/trade/desks', { agentId: id, ...plan({ plan: 'steady', market: 'ETH' }) })).body.id; let v = (await call('GET', `/trade/desks/${x}`)).body; expect(v.fills).toHaveLength(1); expect(v.fills[0].usd).toBe(usd(100).toString()); expect(await runPlans()).toBe(0);
    await expect(agent.trade({ market: 'ETH', side: 'buy', usd: usd(10) })).rejects.toMatchObject({ code: 'desk_has_plan' }); await (await db()).query("update trade_desks set last_run = current_date - 1"); expect(await runPlans()).toBe(1); await recordValues(); v = (await call('GET', `/trade/desks/${x}`)).body; expect(v.fills).toHaveLength(2); expect(v.values).toHaveLength(1);
  });
  it('tests a plan on real closes, and says when there are too few', async () => {
    const r = (await call('POST', '/trade/backtest', plan({ plan: 'dips', market: 'ETH' }))).body; expect(r.days).toBe(60); expect(r.values).toHaveLength(60); prices({ ETH: [1, 2, 3] }); expect((await call('POST', '/trade/backtest', plan({ plan: 'dips', market: 'ETH' }))).body.error.code).toBe('little_history'); expect((await call('POST', '/trade/backtest', plan({ plan: 'dips', market: 'NVDAc' }), { 'x-vercel-ip-country': 'US' })).status).toBe(451);
  });
});
