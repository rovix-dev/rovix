import { createServer, type Server } from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { keccak256, maxUint256, toHex, type Address, type Hex } from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { startChain, deployProtocol, openAccount, revertName, user, usd, type Chain, type Deployment, RovixAccountAbi as A, RovixProtocolAbi, TestUSDC } from './chain';
import { RovixEarnAbi as E } from '../contracts/abi';
import { RovixEarnBytecode } from '../contracts/abi/bytecode';
import { TestVault } from '../contracts/abi/test';
import { handle } from '@/server/api';
import { openai } from '@/server/openai';
import { sendEarnings } from '@/server/payments';
import { closeDb, db } from '@/server/db';
import { resetEnv } from '@/server/env';
import { resetChain } from '@/server/chain';
import { forgetModels } from '@/server/models';

let c: Chain, d: Deployment, earn: Address, vault: Address;
const owner = user(2), other = user(3), ref = (n: number) => keccak256(toHex(`r${n}`));
const usdc = (fn: string, args: unknown[], who = d.admin) => c.write(who, d.usdc, TestUSDC.abi, fn, args), bal = (a: Address) => c.read<bigint>(d.usdc, TestUSDC.abi, 'balanceOf', [a]);
const at = <T = bigint>(fn: string, who = owner.address) => c.read<T>(earn, E, fn, [who]), charge = (who: Address, amount: bigint, r: Hex) => c.write(d.operator, earn, E, 'charge', [[{ owner: who, amount, ref: r }]]);
const fund = async (who: typeof owner, n: number) => { await usdc('mint', [who.address, usd(n)]); await usdc('approve', [earn, maxUint256], who as any); await c.write(who, earn, E, 'deposit', [usd(n)]); };
const gain = (n: number) => usdc('mint', [vault, usd(n)]);
beforeAll(async () => {
  c = await startChain(); d = await deployProtocol(c);
  vault = await c.deploy(d.admin, TestVault.abi, TestVault.bytecode, [d.usdc]); earn = await c.deploy(d.admin, E, RovixEarnBytecode, [d.protocol, vault]);
});
afterAll(async () => { await closeDb(); c?.stop(); model?.close(); for (const k of ['ROVIX_LOCAL_EARN', 'ROVIX_LOCAL_VAULT', 'ROVIX_MODELS_URL', 'ROVIX_MODELS_KEY', 'ROVIX_AI_TRUST']) delete process.env[k]; });
let model: Server;

describe('RovixEarn', () => {
  it('can charge what was earned and never a cent of the deposit', async () => {
    await fund(owner, 1000); expect(await at('earned')).toBe(0n); expect(await revertName(charge(owner.address, 1n, ref(1)))).toBe('NotEarned');
    await gain(50); const got = await at('earned'); expect(got > usd(49.99) && got <= usd(50)).toBe(true);
    expect(await revertName(charge(owner.address, got + 1n, ref(1)))).toBe('NotEarned');
    const before = await bal(d.revenue); await charge(owner.address, usd(20), ref(1)); expect((await bal(d.revenue)) - before).toBe(usd(20));
    const left = await at('earned'); if (left) await charge(owner.address, left, ref(2)).catch(async () => charge(owner.address, left - 2n, ref(3)));
    expect((await at('worth')) >= usd(1000)).toBe(true); expect(await revertName(charge(owner.address, usd(1), ref(4)))).toBe('NotEarned');
  });

  it('refuses everyone but Rovix, a second use of one charge, and an owner who said no', async () => {
    await gain(10); expect(await revertName(c.write(other, earn, E, 'charge', [[{ owner: owner.address, amount: 1n, ref: ref(9) }]]))).toBe('NotOperator');
    await charge(owner.address, usd(1), ref(10)); expect(await revertName(charge(owner.address, usd(1), ref(10)))).toBe('AlreadyCharged');
    await c.write(owner, earn, E, 'setAi', [false]); expect(await revertName(charge(owner.address, usd(1), ref(11)))).toBe('AiNotAllowed'); await c.write(owner, earn, E, 'setAi', [true]);
  });

  it('keeps owners apart, and lets each leave whatever Rovix does', async () => {
    await fund(other, 500); expect(await at('earned', other.address)).toBe(0n); expect(await revertName(charge(other.address, usd(1), ref(20)))).toBe('NotEarned');
    expect(await revertName(c.write(other, earn, E, 'withdraw', [usd(501), other.address]))).toMatch(/MoreThanYouHave/);
    await c.write(d.admin, d.protocol, RovixProtocolAbi, 'setPaused', [true]); expect(await revertName(c.write(owner, earn, E, 'deposit', [usd(1)]))).toBe('Paused'); expect(await revertName(charge(owner.address, 1n, ref(21)))).toBe('Paused');
    await c.write(other, earn, E, 'withdraw', [usd(200), other.address]); await c.write(other, earn, E, 'withdrawAll', [other.address]); expect((await bal(other.address)) >= usd(500) - 3n).toBe(true); expect(await at('worth', other.address)).toBe(0n);
    await c.write(d.admin, d.protocol, RovixProtocolAbi, 'setPaused', [false]);
  });

  it('charges nothing after a loss, and hands over the shares when the vault cannot pay', async () => {
    await c.write(owner, vault, TestVault.abi, 'lose', [usd(100)]); expect(await at('earned')).toBe(0n); expect((await at('worth')) < usd(1000)).toBe(true); expect(await revertName(charge(owner.address, 1n, ref(30)))).toBe('NotEarned');
    await c.write(owner, vault, TestVault.abi, 'setDry', [true]); await expect(c.write(owner, earn, E, 'withdrawAll', [owner.address])).rejects.toThrow();
    await c.write(owner, earn, E, 'takeShares', [owner.address]); expect((await c.read<bigint>(vault, TestVault.abi, 'balanceOf', [owner.address])) > 0n).toBe(true); expect(await at('worth')).toBe(0n);
    await c.write(owner, vault, TestVault.abi, 'setDry', [false]); await c.write(owner, vault, TestVault.abi, 'redeem', [await c.read<bigint>(vault, TestVault.abi, 'balanceOf', [owner.address]), owner.address, owner.address]);
  });

  it('holds through 120 random moves: shares add up, and no charge reaches a deposit', async () => {
    const who = [user(5), user(6), user(7)]; let seed = 7; const rnd = (n: number) => (seed = (seed * 1103515245 + 12345) % 2147483648) % n;
    for (const w of who) { await usdc('mint', [w.address, usd(10_000)]); await usdc('approve', [earn, maxUint256], w as any); }
    for (let i = 0; i < 120; i++) {
      const w = who[rnd(3)], k = rnd(6), n = BigInt(rnd(90_000_000) + 1);
      if (k < 2) await c.write(w, earn, E, 'deposit', [n]); else if (k === 2) await gain(rnd(5) + 0.123457); else if (k === 3) await c.write(w, earn, E, 'withdraw', [n, w.address]).catch(() => {});
      else { const put = (await c.read<any>(earn, E, 'positions', [w.address]))[1], e = await at('earned', w.address); if (e > 0n) { await charge(w.address, 1n + BigInt(rnd(Number(e))), keccak256(toHex(`f${i}`))).catch(() => {}); expect((await at('worth', w.address)) >= put).toBe(true); expect((await c.read<any>(earn, E, 'positions', [w.address]))[1]).toBe(put); } }
      if (i % 20 === 0) { let sum = 0n; for (const x of who) sum += (await c.read<any>(earn, E, 'positions', [x.address]))[0]; expect(await c.read<bigint>(vault, TestVault.abi, 'balanceOf', [earn])).toBe(sum); expect(await bal(earn)).toBe(0n); }
    }
    for (const w of who) await c.write(w, earn, E, 'withdrawAll', [w.address]).catch(() => {}); expect(await c.read<bigint>(vault, TestVault.abi, 'balanceOf', [earn])).toBe(0n);
  });
});

describe('earnings that pay for AI', () => {
  let account: Address, session = '', key = ''; const origin = 'http://rovix.test';
  const call = async (method: string, path: string, body?: unknown) => { const res = await handle(new Request(`${origin}/api/v1${path}`, { method, body: body === undefined ? undefined : JSON.stringify(body), headers: { cookie: `rovix_session=${session}` } })); return { status: res.status, body: (await res.json()) as any, res }; };
  const did = async (r: { transactionHash: Hex }) => expect((await call('POST', '/account/sync', { txHash: r.transactionHash })).status).toBe(200), me = async () => (await call('GET', '/agents')).body.agents[0], view = async () => (await call('GET', '/earn')).body;
  const ai = async (body: object = {}) => { const r = await openai(new Request(`${origin}/v1/chat/completions`, { method: 'POST', headers: { authorization: `Bearer ${key}` }, body: JSON.stringify({ model: 'good/two', max_tokens: 1000, messages: [{ role: 'user', content: 'Hi' }], ...body }) })), b: any = await r.json(); return b.error?.code ?? 'ok'; };
  const limits = (per: number, day: number) => ({ perPayment: usd(per), daily: usd(day), monthly: usd(1000), approvedPayeesOnly: false, modelsDaily: usd(day) });
  beforeAll(async () => {
    model = createServer((req, res) => { let t = ''; req.on('data', (x) => (t += x)); req.on('end', () => res.end(JSON.stringify(req.url === '/models' ? { data: [{ id: 'good/two', context_length: 128000, pricing: { prompt: '0.000002', completion: '0.00001' } }] } : { choices: [{ message: { content: 'Hello' } }], usage: { prompt_tokens: 1000, completion_tokens: 500 } }))); });
    const port = await new Promise<number>((ok) => model.listen(0, () => ok((model.address() as any).port)));
    Object.assign(process.env, { NEXT_PUBLIC_ROVIX_CHAIN: '31337', NEXT_PUBLIC_ROVIX_PROTOCOL: d.protocol, ROVIX_RPC_URL: c.rpcUrl, ROVIX_OPERATOR_KEY: toHex(d.operator.getHdKey().privateKey!), DATABASE_URL: process.env.TEST_DATABASE_URL ?? 'memory:', ROVIX_LOCAL_EARN: earn, ROVIX_LOCAL_VAULT: vault, ROVIX_AI_TRUST: '20000000', ROVIX_MODELS_URL: `http://127.0.0.1:${port}`, ROVIX_MODELS_KEY: 'x' });
    resetEnv(); resetChain(); forgetModels();
    const s = (await call('POST', '/auth/start', { address: owner.address })).body.message, f = await call('POST', '/auth/finish', { message: s, signature: await owner.signMessage({ message: s }) }); session = /rovix_session=([^;]+)/.exec(f.res.headers.get('set-cookie')!)![1];
    account = await openAccount(c, d, owner, usd(20)); await did(await c.write(owner, account, A, 'createAgent', [privateKeyToAccount(generatePrivateKey()).address, limits(5, 50), 0n, []])); key = (await call('POST', `/agents/${(await me()).id}/ai-key`, {})).body.key;
  });

  it('pays for an agent that has no money of its own, inside its limits', async () => {
    expect(await ai()).toBe('insufficient_funds'); await fund(owner, 1000); await did(await c.write(owner, earn, E, 'setAi', [true])); expect(await ai()).toBe('insufficient_funds');
    await gain(1); expect(await view()).toMatchObject({ open: true, deposited: '1000000000', ai: true }); expect(await ai()).toBe('ok');
    // 1,000 in at $2 a million and 500 out at $10, plus 8%, is $0.00756.
    const a = await me(); expect(a).toMatchObject({ spentToday: '7560', spentTotal: '7560', allocated: '0', reserved: '0' }); expect((await view()).spent).toBe('7560'); expect((await call('GET', '/ai/calls')).body.calls[0]).toMatchObject({ fromEarnings: true, price: '7560' });
    await did(await c.write(owner, account, A, 'setLimits', [1n, limits(5, 0.01)])); expect(await ai()).toBe('over_daily_budget'); await did(await c.write(owner, account, A, 'setLimits', [1n, limits(5, 50)]));
  });

  it('never promises the same cent twice, however many calls arrive at once', async () => {
    const left = BigInt((await view()).earned), r: unknown[] = []; for (let i = 0; i < 20; i++) r.push(...(await Promise.all(Array.from({ length: 8 }, () => ai())))); const ok = r.filter((x) => x === 'ok').length; expect(ok).toBeGreaterThan(20); expect(ok).toBeLessThan(160);
    const spent = BigInt((await view()).spent) - 7560n; expect(spent <= BigInt(ok) * 7560n && spent > BigInt(ok - 1) * 7560n).toBe(true); /* The last one is cut to what is left. */ expect(spent <= left).toBe(true);
  }, 60_000);

  it('charges it on chain in one go, and the books match', async () => {
    const spent = BigInt((await view()).spent), before = await bal(d.revenue); expect(await sendEarnings()).toBe(0); expect(await sendEarnings(true)).toBe(1); expect((await bal(d.revenue)) - before).toBe(spent); expect(await sendEarnings(true)).toBe(0);
    expect((await (await db()).query("select abs(balance)::text as b from ledger_accounts where id = 'revenue'"))[0].b).toBe((await bal(d.revenue)).toString()); expect((await at('worth')) >= usd(1000)).toBe(true);
    await (await db()).query('update accounts set reconciled_at = null'); expect((await call('POST', '/account/sync', {})).body.reconciled).toBe(true); expect((await me()).spentToday).toBe(spent.toString());
  });

  it('writes off what an owner took out first, and stops when they say no', async () => {
    await gain(1); expect(await ai()).toBe('ok'); await did(await c.write(owner, earn, E, 'withdrawAll', [owner.address])); expect(await sendEarnings(true)).toBe(0); expect((await call('GET', '/ai/calls')).body.calls[0].status).toBe('written_off'); expect(await ai()).toBe('insufficient_funds');
    await fund(owner, 100); await gain(2); await did(await c.write(owner, earn, E, 'setAi', [false])); expect(await ai()).toBe('insufficient_funds'); expect((await view()).ai).toBe(false);
    // With money of its own, the agent carries on from that.
    await did(await c.write(owner, account, A, 'setAllocation', [1n, usd(5)])); expect(await ai()).toBe('ok'); expect((await me()).reserved).toBe('7560');
  });
});
