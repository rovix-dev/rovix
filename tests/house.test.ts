import { createServer, type Server } from 'node:http';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { getAddress, toHex, type Address } from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { Rovix } from '@rovix/sdk';
import { RovixSharesAbi, RovixSharesV2Abi as H, RovixVaultV2Abi as K } from '../contracts/abi';
import { RovixSharesBytecode, RovixSharesV2Bytecode } from '../contracts/abi/bytecode';
import { startChain, deployProtocol, openAccount, user, usd, type Chain, type Deployment, RovixAccountAbi as A, TestFeed, TestPool, TestStock } from './chain';
import { handle } from '@/server/api';
import { runJobs } from '@/server/jobs';
import { closeDb, db } from '@/server/db';
import { resetEnv } from '@/server/env';
import { resetChain } from '@/server/chain';
import { forgetModels } from '@/server/models';
import { chargeStocks, countAdded, sellStockFees } from '@/server/payments';
import { forgetShares } from '@/server/shares';
import { forgetStocks } from '@/server/stocks';

/** House Money from end to end, starting with someone whose stocks are in the earlier vault. One share starts at $150. */
let c: Chain, d: Deployment, old: Address, hub: Address, account: Address, vault: Address, before: Address, agent: Rovix, session = '', model: Server;
const owner = user(2), shop = user(6).address, origin = 'http://rovix.test', key = generatePrivateKey(), UNIT = 10n ** 8n;
const api: typeof fetch = async (i, init) => handle(new Request(i as any, init));
const call = async (method: string, path: string, body?: unknown) => { const res = await handle(new Request(`${origin}/api/v1${path}`, { method, body: body === undefined ? undefined : JSON.stringify(body), headers: { cookie: `rovix_session=${session}` } })); return { status: res.status, body: (await res.json()) as any, res }; };
const own = async (fn: string, args: unknown[], at: Address, abi: any) => { const r = await c.write(owner, at, abi, fn, args); return call('POST', '/account/sync', { txHash: r.transactionHash }); };
const held = (a: Address) => c.read<bigint>(d.stock, TestStock.abi, 'balanceOf', [a]), stocks = async () => (await call('GET', '/stocks')).body, line = async () => (await stocks()).holdings[0].line;
const price = async (p: number) => { await c.write(d.admin, d.feed, TestFeed.abi, 'set', [BigInt(p * 1e8), (await c.pub.getBlock()).timestamp]); await c.write(d.admin, d.pool, TestPool.abi, 'set', [BigInt(p * 1e8), false]); };
const why = async (p: Promise<any>) => { try { await p; return { code: 'ok', message: '' }; } catch (e: any) { return { code: e.code as string, message: e.message as string }; } };
const pay = (dollars: number) => agent.pay({ payee: shop, amount: usd(dollars) }, { rail: 'stock' });
const use = (version: '1' | '2') => { Object.assign(process.env, version === '1' ? { ROVIX_LOCAL_SHARES: old } : { ROVIX_LOCAL_SHARES: hub, ROVIX_LOCAL_SHARES_VERSION: '2', ROVIX_LOCAL_SHARES_OLDER: old }); resetEnv(); resetChain(); forgetStocks(); forgetShares(); };

beforeAll(async () => {
  model = createServer((req, res) => { req.resume(); req.on('end', () => res.end(JSON.stringify(req.url === '/models' ? { data: [{ id: 'good/two', name: 'two', context_length: 128000, pricing: { prompt: '0.0002', completion: '0.001' }, supported_parameters: ['tools'], architecture: { input_modalities: ['text'], output_modalities: ['text'] } }] } : { id: 'x', object: 'chat.completion', model: 'good/two', choices: [{ index: 0, message: { role: 'assistant', content: 'Hello' }, finish_reason: 'stop' }], usage: { prompt_tokens: 1000, completion_tokens: 500 } }))); });
  const port = await new Promise<number>((ok) => model.listen(0, () => ok((model.address() as any).port)));
  c = await startChain(); d = await deployProtocol(c); const list = [{ token: d.stock, pool: d.pool, feed: d.feed }]; old = await c.deploy(d.admin, RovixSharesAbi, RovixSharesBytecode, [d.protocol, list]); hub = await c.deploy(d.admin, H, RovixSharesV2Bytecode, [d.protocol, list]);
  Object.assign(process.env, { NEXT_PUBLIC_ROVIX_CHAIN: '31337', NEXT_PUBLIC_ROVIX_PROTOCOL: d.protocol, ROVIX_RPC_URL: c.rpcUrl, ROVIX_OPERATOR_KEY: toHex(d.operator.getHdKey().privateKey!), DATABASE_URL: process.env.TEST_DATABASE_URL ?? 'memory:', ROVIX_MODELS_URL: `http://127.0.0.1:${port}`, ROVIX_MODELS_KEY: 'k', ROVIX_AI_TRUST: '20000000' }); forgetModels(); use('1');
  const s = (await call('POST', '/auth/start', { address: owner.address })).body.message, f = await call('POST', '/auth/finish', { message: s, signature: await owner.signMessage({ message: s }) }); session = /rovix_session=([^;]+)/.exec(f.res.headers.get('set-cookie')!)![1];
  account = await openAccount(c, d, owner, usd(100)); await own('createAgent', [privateKeyToAccount(key).address, { perPayment: usd(100), daily: usd(1000), monthly: usd(5000), approvedPayeesOnly: false, modelsDaily: usd(20) }, 0n, []], account, A);
  agent = new Rovix({ account, agentId: 1, privateKey: key, apiUrl: origin, fetch: api });
});
afterAll(async () => { await closeDb(); c?.stop(); model?.close(); for (const k of ['ROVIX_MODELS_URL', 'ROVIX_MODELS_KEY', 'ROVIX_AI_TRUST', 'ROVIX_LOCAL_SHARES', 'ROVIX_LOCAL_SHARES_VERSION', 'ROVIX_LOCAL_SHARES_OLDER']) delete process.env[k]; });

it('leaves the live contract as it is, and offers nothing there that it cannot do', async () => {
  before = (await stocks()).vault; await c.write(d.admin, d.stock, TestStock.abi, 'mint', [before, 10n * UNIT]); await own('openWith', [account, 1n, [d.stock], [10n * UNIT]], old, RovixSharesAbi);
  expect((await pay(15)).status).toBe('settled'); expect(await stocks()).toMatchObject({ canLine: false, older: [], holdings: [{ line: null }] }); expect(await countAdded()).toBe(0);
});

it('finds stocks in the earlier vault, moves them, and keeps the history', async () => {
  // One more is paid on the old contract and only heard of after the switch.
  const s = await call('GET', '/payments'); expect(s.body.payments).toHaveLength(1); use('2'); const now = await stocks(); vault = now.vault; expect(vault).not.toBe(before);
  const left = await held(before); expect(now).toMatchObject({ canLine: true, opened: false, holdings: [], older: [{ vault: before, symbol: 'NVDAc', units: left.toString(), budgets: [{ agent: '1' }] }] }); expect((await why(pay(5))).code).toBe('no_stock');
  await own('withdraw', [d.stock, vault, left], before, K); await own('openWith', [account, 1n, [d.stock], [20n * UNIT]], hub, H); const after = await stocks(); expect(after).toMatchObject({ older: [], opened: true }); expect(after.holdings[0].units).toBe(left.toString()); expect((await pay(15)).status).toBe('settled'); expect((await call('GET', '/payments')).body.payments).toHaveLength(2);
  expect(await sellStockFees()).toBe(0); // Nothing over a dollar, on either.
});

it('spends the gain, says why when there is none, and shows what was earned', async () => {
  const worth = BigInt((await stocks()).holdings[0].value); await own('setLine', [d.stock, worth], vault, K); expect(await line()).toEqual({ keep: worth.toString(), spare: '0', spent: '0' });
  const no = await why(pay(1)); expect(no).toEqual({ code: 'below_line', message: 'The owner lets agents spend only what NVDAc has gained, and that is $0.00 right now.' });
  await price(165); const l = await line(), gain = BigInt(l.spare); expect(gain).toBeGreaterThan(usd(140)); const s: any = await agent.status(); expect(BigInt(s.stock.worth)).toBeLessThanOrEqual(gain); expect(BigInt(s.stock.worth)).toBeGreaterThan((gain * 96n) / 100n);
  expect((await pay(90)).status).toBe('settled'); const then = await line(); expect(then.spent).toBe(usd(91.35).toString()); expect(then.keep).toBe(worth.toString()); expect((await why(pay(90))).code).toBe('below_line'); expect((await pay(40)).status).toBe('settled');
  await price(150); expect((await why(pay(1))).code).toBe('below_line'); expect((await line()).spare).toBe('0');
});

it('counts stock that is added as soon as it is seen, so it is never spent as a gain', async () => {
  const was = BigInt((await line()).keep), r = await c.write(d.admin, d.stock, TestStock.abi, 'mint', [vault, UNIT]); expect((await why(pay(1))).code).toBe('below_line'); await call('POST', '/account/sync', { txHash: r.transactionHash });
  expect(await c.read<bigint[]>(vault, K, 'gains', [d.stock]).then((g) => g[2])).toBe(0n); expect(BigInt((await line()).keep) - was).toBe(usd(150) + 1n);
  await c.write(d.admin, d.stock, TestStock.abi, 'mint', [vault, UNIT / 1000n]); expect(await countAdded()).toBe(0); // 15 cents waits for the next payment.
  await c.write(d.admin, d.stock, TestStock.abi, 'mint', [vault, UNIT / 10n]); const out: any = await runJobs(); expect(out.stocks.added).toBe(1); expect(Object.values(out)).not.toContain('failed');
});

it('pays AI bills from gains, and waits out a dip without writing them off', async () => {
  await price(200); const id = (await call('GET', '/agents')).body.agents[0].id, q = (await db()).query;
  const owed = (n: number) => q("insert into ai_calls (id, account, agent_id, asked, model, status, source, price, created_at) values ($1,$2,$3,'good/two','good/two','done','stock',$4, now() - interval '2 days')", [`aic_${n}`, account.toLowerCase(), id, 400_000n]);
  await owed(1); expect(await chargeStocks()).toBe(1); expect((await q("select status from payments where rail = 'models'"))[0].status).toBe('settled');
  await price(100); await owed(2); expect(await chargeStocks()).toBe(0); expect((await q("select status from ai_calls where id = 'aic_2'"))[0].status).toBe('done'); await price(200); await q('update agents set stock_rest_until = null'); expect(await chargeStocks()).toBe(1);
  await price(100); await owed(3); await q("update ai_calls set created_at = now() - interval '15 days' where id = 'aic_3'"); await q('update agents set stock_rest_until = null'); await chargeStocks(); expect((await q("select status from ai_calls where id = 'aic_3'"))[0].status).toBe('written_off');
});

it('lets the owner take the line away, and the books still match', async () => {
  await price(150); expect((await why(pay(1))).code).toBe('below_line'); await own('setLine', [d.stock, 0n], vault, K); expect(await line()).toBe(null); expect(await (await db()).query('select * from stock_lines')).toEqual([]); expect((await pay(1)).status).toBe('settled');
  await own('withdraw', [d.stock, owner.address, await held(vault)], vault, K); await (await db()).query('update accounts set reconciled_at = null'); expect((await call('POST', '/account/sync', {})).body.reconciled).toBe(true); expect(getAddress(account)).toBe(account);
});
