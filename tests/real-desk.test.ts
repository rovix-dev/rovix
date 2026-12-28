import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { maxUint256, toHex, type Address, type Hex } from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { Rovix } from '@rovix/sdk';
import { startChain, deployProtocol, openAccount, user, usd, type Chain, type Deployment, RovixAccountAbi as A, TestFeed, TestPool, TestStock, TestUSDC } from './chain';
import { RovixDeskAbi as D, RovixTradeAbi as T } from '../contracts/abi';
import { RovixTradeBytecode } from '../contracts/abi/bytecode';
import { handle } from '@/server/api';
import { forgetPrices, recordValues, runPlans } from '@/server/trading';
import { forgetDesks } from '@/server/desks';
import { closeDb, db } from '@/server/db';
import { resetEnv } from '@/server/env';
import { resetChain } from '@/server/chain';

// Desks with real money, from the owner's wallet to the receipt, against a real local chain.
let c: Chain, d: Deployment, account: Address, home: Address, session = '', ids: string[] = [], keys: Hex[] = [], agents: Rovix[] = [], desk: { id: string; address: Address }; const owner = user(2), origin = 'http://rovix.test', limits = { perTrade: usd(300), daily: usd(600), slippageBps: 100, monthlyLossBps: 1000 };
const call = async (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) => { const res = await handle(new Request(`${origin}/api/v1${path}`, { method, body: body === undefined ? undefined : JSON.stringify(body), headers: { cookie: `rovix_session=${session}`, ...headers } })); return { status: res.status, body: (await res.json()) as any, res }; };
const prices = async (now: number, before = now) => { process.env.ROVIX_LOCAL_PRICES = JSON.stringify({ NVDAc: [...Array(60).fill(before), now], ETH: Array(61).fill(2000) }); forgetPrices(); await c.write(d.admin, d.feed, TestFeed.abi, 'set', [BigInt(now * 1e8), (await c.pub.getBlock()).timestamp]); await c.write(d.admin, d.pool, TestPool.abi, 'set', [BigInt(now * 1e8), false]); };
const own = (address: Address, fn: string, args: unknown[] = []) => c.write(owner, address, D, fn, args), openOn = (key: Hex, n = 1000, plans = false) => c.write(owner, home, T, 'open', [privateKeyToAccount(key).address, limits, plans, usd(n)]), see = async (id = desk.id) => (await call('GET', `/trade/desks/${id}`)).body;
const bal = (a: Address, t = d.usdc) => c.read<bigint>(t, TestUSDC.abi, 'balanceOf', [a]);

beforeAll(async () => {
  c = await startChain(); d = await deployProtocol(c); home = await c.deploy(d.admin, T, RovixTradeBytecode, [d.protocol, [{ token: d.stock, pool: d.pool, feed: d.feed, maxAge: 100_000 }], usd(5000)]);
  Object.assign(process.env, { NEXT_PUBLIC_ROVIX_CHAIN: '31337', NEXT_PUBLIC_ROVIX_PROTOCOL: d.protocol, ROVIX_RPC_URL: c.rpcUrl, ROVIX_OPERATOR_KEY: toHex(d.operator.getHdKey().privateKey!), DATABASE_URL: process.env.TEST_DATABASE_URL ?? 'memory:', ROVIX_LOCAL_TRADE: home }); resetEnv(); resetChain(); forgetDesks();
  await prices(150); await c.write(d.admin, d.stock, TestStock.abi, 'mint', [d.pool, 10n ** 14n]); await c.write(d.admin, d.usdc, TestUSDC.abi, 'mint', [owner.address, usd(20_000)]); await c.write(owner, d.usdc, TestUSDC.abi, 'approve', [home, maxUint256]);
  const s = (await call('POST', '/auth/start', { address: owner.address })).body.message, f = await call('POST', '/auth/finish', { message: s, signature: await owner.signMessage({ message: s }) }); session = /rovix_session=([^;]+)/.exec(f.res.headers.get('set-cookie')!)![1]; account = await openAccount(c, d, owner, usd(20));
  for (let i = 0; i < 4; i++) { const k = generatePrivateKey(); keys.push(k); await call('POST', '/account/sync', { txHash: (await c.write(owner, account, A, 'createAgent', [privateKeyToAccount(k).address, { perPayment: usd(5), daily: usd(5), monthly: usd(5), approvedPayeesOnly: false, modelsDaily: 0n }, 0n, []])).transactionHash }); agents.push(new Rovix({ account, agentId: i + 1, privateKey: k, apiUrl: origin, fetch: async (u, init) => handle(new Request(u as any, init)) })); }
  ids = (await call('GET', '/agents')).body.agents.map((a: any) => a.id);
});
afterAll(async () => { await closeDb(); c?.stop(); for (const k of ['ROVIX_LOCAL_TRADE', 'ROVIX_LOCAL_PRICES']) delete process.env[k]; });

describe('a desk with real money', () => {
  it('is linked only to the agent and owner that Base says', async () => {
    const r = await openOn(keys[0]); expect((await call('POST', '/trade/desks/real', { agentId: ids[1], plan: 'agent', txHash: r.transactionHash })).body.error.code).toBe('not_this_agent'); expect((await call('POST', '/trade/desks/real', { agentId: ids[0], plan: 'agent', txHash: (await c.write(owner, d.usdc, TestUSDC.abi, 'approve', [home, maxUint256])).transactionHash })).body.error.code).toBe('not_a_desk'); expect((await call('POST', '/trade/desks/real', { agentId: ids[0], plan: 'agent', txHash: r.transactionHash }, { cookie: '' })).status).toBe(401);
    const made = await call('POST', '/trade/desks/real', { agentId: ids[0], plan: 'agent', txHash: r.transactionHash }); expect(made.status).toBe(200); expect((await call('POST', '/trade/desks/real', { agentId: ids[0], plan: 'agent', txHash: r.transactionHash })).body.id).toBe(made.body.id);
    const v = await see(made.body.id); desk = v; expect(v).toMatchObject({ practice: false, value: usd(1000).toString(), made: '0', returnBps: 0, wrongKey: false, frozen: false }); expect(await bal(v.address)).toBe(usd(1000)); expect((await call('GET', '/trade')).body.real).toMatchObject({ most: usd(5000).toString() });
  });

  it('trades what the agent signed, and records what really happened', async () => {
    const t = await agents[0].trade({ market: 'NVDAc', side: 'buy', usd: usd(300) }); expect(t).toMatchObject({ practice: false, usd: usd(300).toString(), units: '200000000', price: '15000000000' }); expect(t.txHash).toMatch(/^0x/); expect(await bal(desk.address, d.stock)).toBe(200000000n);
    await prices(180); let v = await see(); expect(v).toMatchObject({ made: usd(60).toString(), returnBps: 600, cash: usd(700).toString() }); expect(v.holdings[0]).toMatchObject({ market: 'NVDAc', cost: usd(300).toString(), value: usd(360).toString() });
    const s = await agents[0].trade({ market: 'NVDAc', side: 'sell', units: 100000000n }); expect(s).toMatchObject({ usd: usd(180).toString(), gain: usd(30).toString() }); v = await see(); expect(v.fills).toHaveLength(2); expect(v.tradedToday).toBe(usd(480).toString()); expect((await agents[0].desk()).practice).toBe(false); expect((await call('GET', '/account')).body.totals.inAccount).toBe(usd(20).toString());
  });

  it('says why a trade was refused, and moves nothing', async () => {
    const before = await bal(desk.address), no = (o: any, a = agents[0]) => a.trade({ market: 'NVDAc', side: 'buy', ...o }).then(() => 'ok', (e) => e.code); expect(await no({ usd: usd(301) })).toBe('over_trade_limit'); expect(await no({ usd: usd(121) })).toBe('over_daily_limit'); expect(await no({ usd: usd(0.5) })).toBe('too_small'); expect(await no({ usd: usd(5) }, agents[1])).toBe('no_desk');
    await c.write(d.admin, d.pool, TestPool.abi, 'set', [183n * 10n ** 8n, false]); expect(await no({ usd: usd(5) })).toBe('price_too_far'); await prices(180);
    // An old SDK that does not sign, and one asked to sign something else.
    const raw = async (body: object) => { try { await (agents[0] as any).call('POST', '/agent/trades', body); return 'ok'; } catch (e: any) { return e.code; } }; expect(await raw({ market: 'NVDAc', side: 'buy', usd: '5000000' })).toBe('signature_needed'); const { sign } = await (agents[0] as any).call('POST', '/agent/trades/quote', { market: 'NVDAc', side: 'buy', usd: '5000000' });
    expect(await raw({ market: 'NVDAc', side: 'sell', usd: '5000000', signed: sign.trade, signature: '0x1234' })).toBe('signature_mismatch'); expect(await raw({ market: 'NVDAc', side: 'buy', usd: '5000000', signed: sign.trade, signature: '0x1234' })).toBe('bad_signature'); expect(await bal(desk.address)).toBe(before);
  });

  it('handles several orders at once, each on its own', async () => {
    await own(desk.address, 'setLimits', [{ ...limits, daily: usd(5000) }]); const r = await Promise.all(Array.from({ length: 5 }, () => agents[0].trade({ market: 'NVDAc', side: 'buy', usd: usd(20) }))); expect(new Set(r.map((x) => x.txHash)).size).toBe(5); expect((await see()).fills).toHaveLength(7); expect((await see()).limits.daily).toBe(usd(5000).toString()); await expect(agents[0].trade({ market: 'NVDAc', side: 'sell', units: 160000000n })).rejects.toMatchObject({ code: 'not_enough' });
  }, 60_000);

  it('freezes in one tap, and shows its results without saying whose they are', async () => {
    await call('PATCH', `/trade/desks/${desk.id}`, { frozen: true }); await expect(agents[0].trade({ market: 'NVDAc', side: 'buy', usd: usd(5) })).rejects.toMatchObject({ code: 'desk_frozen' }); await call('PATCH', `/trade/desks/${desk.id}`, { frozen: false, public: true });
    const p = await call('GET', `/trade/public/${desk.id}`, undefined, { cookie: '' }), text = JSON.stringify(p.body).toLowerCase(); expect(p.body.practice).toBe(false); for (const x of [desk.address, owner.address, account, ids[0]]) expect(text).not.toContain(x.toLowerCase()); expect(text).not.toContain('txhash');
    expect((await call('PATCH', `/trade/desks/${desk.id}`, { close: true })).body.error.code).toBe('desk_has_money'); expect((await call('PATCH', `/trade/desks/${desk.id}`, { limits: { perTrade: '1000000', daily: '1000000', slippageBps: 100, monthlyLossBps: 100 } })).body.error.code).toBe('on_chain');
  });

  it('counts money added and taken out as neither gain nor loss', async () => {
    const v = await see(); await c.write(owner, d.usdc, TestUSDC.abi, 'approve', [desk.address, maxUint256]); await own(desk.address, 'deposit', [usd(500)]); await own(desk.address, 'withdraw', [d.usdc, usd(200), owner.address]); const a = await see(); expect(a.made).toBe(v.made); expect(BigInt(a.value) - BigInt(v.value)).toBe(usd(300)); await recordValues(); expect((await see()).values.at(-1)[1]).toBe(v.made);
  });

  it('writes down a sale the owner makes, once, and shares out what is left', async () => {
    const v = await see(), h = v.holdings[0], half = BigInt(h.raw) / 2n, r = await own(desk.address, 'sell', [d.stock, half, 0n]); expect(BigInt((await see()).holdings[0].cost) * 2n - BigInt(h.cost) <= 2n).toBe(true);
    for (let i = 0; i < 2; i++) expect((await call('POST', `/trade/desks/${desk.id}/sold`, { txHash: r.transactionHash })).status).toBe(200); const a = await see(); expect(a.fills.length).toBe(v.fills.length + 1); expect(a.fills[0]).toMatchObject({ side: 'sell', units: half.toString() }); expect(BigInt(a.holdings[0].cost) * 2n - BigInt(h.cost) <= 2n).toBe(true);
    expect((await call('POST', `/trade/desks/${desk.id}/sold`, { txHash: a.fills.at(-1).txHash })).body.error.code).toBe('not_a_sale');
  });

  it('asks for the new key after a new setup, and then takes it', async () => {
    const k = generatePrivateKey(), next = new Rovix({ account, agentId: 1, privateKey: k, apiUrl: origin, fetch: async (u, init) => handle(new Request(u as any, init)) }); await call('POST', '/account/sync', { txHash: (await c.write(owner, account, A, 'changeSigner', [1n, privateKeyToAccount(k).address])).transactionHash });
    await expect(agents[0].trade({ market: 'NVDAc', side: 'buy', usd: usd(5) })).rejects.toThrow(); await expect(next.trade({ market: 'NVDAc', side: 'buy', usd: usd(5) })).rejects.toMatchObject({ code: 'bad_signature' }); const v = await see(); expect(v.wrongKey).toBe(true); await own(desk.address, 'setSigner', [v.signer]); expect((await next.trade({ market: 'NVDAc', side: 'buy', usd: usd(5) })).practice).toBe(false); expect((await see()).wrongKey).toBe(false);
  });

  it('runs a plan once a day with real money, only where the owner allowed it', async () => {
    await prices(130, 150); const r = await openOn(keys[1], 1000, true), id = (await call('POST', '/trade/desks/real', { agentId: ids[1], plan: 'dips', market: 'NVDAc', txHash: r.transactionHash })).body.id; let v = await see(id); expect(v.fills).toHaveLength(0); // It looks at yesterday, which had not fallen.
    await prices(130); process.env.ROVIX_LOCAL_PRICES = JSON.stringify({ NVDAc: [...Array(59).fill(150), 130, 130] }); forgetPrices(); await (await db()).query('update trade_desks set last_run = current_date - 1 where id = $1', [id]); expect(await runPlans(id)).toBe(1); expect(await runPlans(id)).toBe(0); v = await see(id); expect(v.fills[0]).toMatchObject({ side: 'buy', usd: usd(100).toString() }); await expect(agents[1].trade({ market: 'NVDAc', side: 'buy', usd: usd(5) })).rejects.toMatchObject({ code: 'desk_has_plan' });
    await own(v.address, 'setPlans', [false]); await (await db()).query('update trade_desks set last_run = current_date - 1 where id = $1', [id]); expect(await runPlans(id)).toBe(0); expect((await see(id)).fills).toHaveLength(1);
  });

  it('finds a desk whose page was closed too soon, and lets it take over from practice', async () => {
    await call('POST', '/trade/desks', { agentId: ids[2], plan: 'agent', cash: usd(1000).toString(), limits: { perTrade: '1000000', daily: '1000000', slippageBps: 100, monthlyLossBps: 1000 } }); await openOn(keys[2], 50); const mine = (await call('GET', '/trade')).body.desks.filter((x: any) => x.agentId === ids[2]); expect(mine).toHaveLength(1); expect(mine[0]).toMatchObject({ practice: false, value: usd(50).toString() });
  });

  it('keeps stocks away where they are not offered', async () => {
    const r = await openOn(keys[3], 50); expect((await call('POST', '/trade/desks/real', { agentId: ids[3], plan: 'steady', market: 'NVDAc', txHash: r.transactionHash }, { 'x-vercel-ip-country': 'US' })).status).toBe(451); await call('POST', '/trade/desks/real', { agentId: ids[3], plan: 'agent', txHash: r.transactionHash }, { 'x-vercel-ip-country': 'US' }); await expect(agents[3].trade({ market: 'NVDAc', side: 'buy', usd: usd(5) })).rejects.toMatchObject({ code: 'stocks_not_offered' });
  });

  it('gives everything back when the owner closes it', async () => {
    const v = await see(), had = await bal(owner.address); await prices(130); await own(desk.address, 'sellAllAndWithdraw', [owner.address, v.holdings.reduce((n: bigint, h: any) => n + BigInt(h.least), 0n) * 0n]); expect((await bal(owner.address)) - had >= BigInt(v.cash)).toBe(true); expect(await bal(desk.address)).toBe(0n); expect((await call('PATCH', `/trade/desks/${desk.id}`, { close: true })).status).toBe(200); expect((await call('GET', '/trade')).body.desks.some((x: any) => x.id === desk.id)).toBe(false);
  });
});
