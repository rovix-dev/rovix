import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { maxUint256, zeroAddress, type Address } from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { startChain, deployProtocol, revertName, events, user, usd, type Chain, type Deployment, RovixProtocolAbi, TestFeed, TestPool, TestStock, TestUSDC } from './chain';
import { RovixDeskAbi as D, RovixMarketsAbi as M, RovixTradeAbi as T } from '../contracts/abi';
import { RovixTradeBytecode } from '../contracts/abi/bytecode';

// The contract that holds real trading money, against a real local chain with a stand-in pool.
let c: Chain, d: Deployment, home: Address, markets: Address, desk: Address, nonce = 1n; const owner = user(2), agent = privateKeyToAccount(generatePrivateKey()), UNIT = 10n ** 8n, P = (n: number) => BigInt(Math.round(n * 1e8));
const lim = (o = {}) => ({ perTrade: usd(500), daily: usd(1000), slippageBps: 100, monthlyLossBps: 1000, ...o });
const usdc = (fn: string, args: unknown[], who: any = d.admin) => c.write(who, d.usdc, TestUSDC.abi, fn, args), bal = (a: Address, t: Address = d.usdc) => c.read<bigint>(t, TestUSDC.abi, 'balanceOf', [a]), state = (x = desk) => c.read<any>(x, D, 'state');
const now = async () => (await c.pub.getBlock()).timestamp, price = async (feed: number, pool = feed) => { await c.write(d.admin, d.feed, TestFeed.abi, 'set', [P(feed), await now()]); await c.write(d.admin, d.pool, TestPool.abi, 'set', [P(pool), false]); };
const types = { Trade: [{ name: 'market', type: 'address' }, { name: 'buy', type: 'bool' }, { name: 'amount', type: 'uint256' }, { name: 'minOut', type: 'uint256' }, { name: 'nonce', type: 'uint256' }, { name: 'deadline', type: 'uint256' }] } as const;
const make = async (o: any = {}, by = agent, at = desk) => { const t = { market: d.stock, buy: true, amount: usd(100), minOut: 0n, nonce: nonce++, deadline: (await now()) + 600n, ...o }; return { t, sig: await by.signTypedData({ domain: { name: 'Rovix Desk', version: '1', chainId: 31337, verifyingContract: at }, types, primaryType: 'Trade', message: t }) }; };
const go = async (o: any = {}, at = desk, from: any = d.operator) => { const x = await make(o, agent, at); return c.write(from, at, D, 'trade', [x.t, x.sig]); };
const own = (fn: string, args: unknown[] = [], at = desk) => c.write(owner, at, D, fn, args), wait = async (s: number) => { await c.test.increaseTime({ seconds: s }); await c.test.mine({ blocks: 1 }); };
const open = async (n = 1000, plans = false, l = lim(), who: any = owner) => { const r = await c.write(who, home, T, 'open', [agent.address, l, plans, usd(n)]); return events(r, T).find((e) => e.eventName === 'DeskOpened')!.args.desk as Address; };

beforeAll(async () => {
  c = await startChain(); d = await deployProtocol(c); home = await c.deploy(d.admin, T, RovixTradeBytecode, [d.protocol, [{ token: d.stock, pool: d.pool, feed: d.feed, maxAge: 3600 }], usd(5000)]); markets = await c.read(home, T, 'markets');
  await c.write(d.admin, d.stock, TestStock.abi, 'mint', [d.pool, 10n ** 14n]);
  for (const w of [owner, user(3)]) { await usdc('mint', [w.address, usd(50_000)]); await usdc('approve', [home, maxUint256], w); } await price(150); desk = await open(); await usdc('approve', [desk, maxUint256], owner);
});
afterAll(() => c?.stop());

describe('RovixDesk', () => {
  it('opens with its own money, a cap and sensible limits only', async () => {
    const s = await state(); expect(s).toMatchObject({ owner: owner.address, signer: agent.address, frozen: false, plans: false, cash: usd(1000), equity: usd(1000), monthStart: usd(1000), putIn: usd(1000) }); expect(await c.read(home, T, 'desksOf', [owner.address])).toEqual([desk]);
    expect(await revertName(open(5001))).toBe('OverDeskLimit'); expect(await revertName(open(0.5))).toBe('TooLittle'); expect(await revertName(own('deposit', [usd(4001)]))).toBe('OverDeskLimit');
    for (const bad of [{ perTrade: usd(1001) }, { slippageBps: 0 }, { slippageBps: 1001 }, { monthlyLossBps: 0 }, { monthlyLossBps: 10_001 }, { perTrade: 1n }]) expect(await revertName(own('setLimits', [lim(bad)]))).toBe('BadLimits');
    expect(await revertName(c.write(user(3), desk, D, 'open', [user(3).address, agent.address, lim(), true, 0n]))).toBe('AlreadyOpened'); expect(await revertName(c.write(user(3), await c.read(home, T, 'deskImplementation'), D, 'open', [user(3).address, agent.address, lim(), true, 0n]))).toBe('AlreadyOpened');
  });

  it('buys and sells what the agent signed, and keeps everything on the desk', async () => {
    const pool = await bal(d.pool); await go(); let s = await state(); expect(s.cash).toBe(usd(900)); expect(s.holdings).toHaveLength(1); expect(s.holdings[0].units).toBe(66666666n); expect(s.tradedToday).toBe(usd(100)); expect((await bal(d.pool)) - pool).toBe(usd(100));
    await go({ buy: false, amount: s.holdings[0].units }); s = await state(); expect(s.holdings).toHaveLength(0); expect(s.cash > usd(999.99)).toBe(true); expect(await c.read(d.usdc, TestUSDC.abi, 'allowance', [desk, markets])).toBe(0n); expect(await bal(markets)).toBe(0n);
  });

  it('refuses a trade nobody signed, that was changed, used, late or sent by someone else', async () => {
    const x = await make(); for (const o of [{ amount: usd(101) }, { minOut: 1n }, { buy: false }, { nonce: 999n }, { deadline: x.t.deadline + 1n }]) expect(await revertName(c.write(d.operator, desk, D, 'trade', [{ ...x.t, ...o }, x.sig]))).toBe('BadSignature');
    expect(await revertName(c.write(d.operator, desk, D, 'trade', [x.t, '0x']))).toBe('BadSignature'); expect(await revertName(c.write(owner, desk, D, 'trade', [x.t, x.sig]))).toBe('NotOperator'); expect(await revertName(c.write(agent as any, desk, D, 'trade', [x.t, x.sig]))).toBe('NotOperator');
    const y = await make({}, privateKeyToAccount(generatePrivateKey())); expect(await revertName(c.write(d.operator, desk, D, 'trade', [y.t, y.sig]))).toBe('BadSignature'); expect(await revertName(go({ deadline: (await now()) - 1n }))).toBe('TradeExpired');
    const other = await open(10), z = await make({ amount: usd(5) }, agent, other); expect(await revertName(c.write(d.operator, desk, D, 'trade', [z.t, z.sig]))).toBe('BadSignature'); // Signed for another desk.
    await c.write(d.operator, desk, D, 'trade', [x.t, x.sig]); expect(await revertName(c.write(d.operator, desk, D, 'trade', [x.t, x.sig]))).toBe('NonceAlreadyUsed');
    expect(await revertName(c.write(user(9), markets, M, 'uniswapV3SwapCallback', [1n, -1n, '0x']))).toBe('NotThePool'); expect(await revertName(go({ market: d.feed }))).toBe('NotListed');
  });

  it('keeps to each limit, and a new day starts the count again', async () => {
    expect(await revertName(go({ amount: usd(500.01) }))).toBe('OverTradeLimit'); expect(await revertName(go({ amount: usd(0.99) }))).toBe('TooSmall'); expect(await revertName(go({ buy: false, amount: 10n * UNIT }))).toBe('OverTradeLimit');
    const used = (await state()).tradedToday; await go({ amount: usd(500) }); expect(await revertName(go({ amount: usd(1000) - used - usd(500) + 1n }))).toBe('OverDailyLimit'); await wait(86_400); await price(150); expect((await state()).tradedToday).toBe(0n); await go({ amount: usd(10) });
  });

  it('refuses a price too far from the feed, a pool that pays short, an old feed, or less than was signed for', async () => {
    await price(150, 151.6); expect(await revertName(go())).toBe('PriceTooFar'); await price(150, 148.4); expect(await revertName(go({ buy: false, amount: UNIT / 10n }))).toBe('PriceTooFar'); await go({ amount: usd(5) }); // Cheaper than the feed is fine to buy.
    await price(150); expect(await revertName(go({ minOut: 66666667n }))).toBe('PriceTooFar'); await c.write(d.admin, d.pool, TestPool.abi, 'set', [P(150), true]); expect(await revertName(go())).toBe('PriceTooFar'); await price(150);
    await wait(3700); expect(await revertName(go())).toBe('StalePrice'); expect(await revertName(own('sell', [d.stock, UNIT / 10n, 0n]))).toBe('StalePrice'); await price(150);
  });

  it('stops buying at the month\u2019s loss limit, still sells, and money moving in or out does not trip or lift it', async () => {
    await own('sellAllAndWithdraw', [owner.address, 0n]); desk = await open(1000, false, lim({ daily: usd(3000) })); await usdc('approve', [desk, maxUint256], owner); await go({ amount: usd(500) }); await price(125); let s = await state(); expect(s.equity < usd(920) && s.equity > usd(900)).toBe(true); await go({ amount: usd(1) });
    await own('withdraw', [d.usdc, usd(300), owner.address]); await go({ amount: usd(1) }); await own('deposit', [usd(300)]); await go({ amount: usd(1) }); // Still short of 10%, though the desk shrank and grew.
    await price(100); expect(await revertName(go({ amount: usd(1) }))).toBe('LossStop'); await own('withdraw', [d.usdc, usd(100), owner.address]); expect(await revertName(go({ amount: usd(1) }))).toBe('LossStop'); await own('deposit', [usd(100)]); expect(await revertName(go({ amount: usd(1) }))).toBe('LossStop');
    await go({ buy: false, amount: UNIT }); await wait(31 * 86_400); await price(100); await go({ amount: usd(1) }); s = await state(); expect(s.monthStart).toBeLessThan(usd(900)); await price(150);
  });

  it('lets the owner out whatever else is wrong', async () => {
    await c.write(d.admin, d.protocol, RovixProtocolAbi, 'setPaused', [true]); expect(await revertName(go())).toBe('Paused'); expect(await revertName(open())).toBe('TradingPaused'); await own('sell', [d.stock, UNIT / 10n, 0n]); await own('withdraw', [d.usdc, usd(10), user(8).address]); expect(await bal(user(8).address)).toBe(usd(10)); await c.write(d.admin, d.protocol, RovixProtocolAbi, 'setPaused', [false]);
    await own('setFrozen', [true]); expect(await revertName(go())).toBe('DeskFrozen'); await own('sell', [d.stock, UNIT / 10n, 0n]); await own('setFrozen', [false]);
    for (const [fn, args] of [['withdraw', [d.usdc, 1n, user(3).address]], ['withdrawAll', [user(3).address]], ['sell', [d.stock, 1n, 0n]], ['sellAllAndWithdraw', [user(3).address, 0n]], ['setLimits', [lim()]], ['setSigner', [user(3).address]], ['setPlans', [true]], ['setFrozen', [true]], ['deposit', [1n]]] as const) for (const w of [user(3), d.operator, d.admin]) expect(await revertName(c.write(w, desk, D, fn, args as any))).toBe('NotOwner');
    // The feed has broken completely. Tokens still come out as they are.
    await c.write(d.admin, d.feed, TestFeed.abi, 'set', [0n, 0n]); const s = await state(), had = await bal(owner.address); await own('withdrawAll', [owner.address]); expect((await bal(owner.address)) - had).toBe(s.cash); expect(await bal(owner.address, d.stock)).toBe(s.holdings[0].units); const e = await state(); expect(e.holdings).toHaveLength(0); expect(e.equity).toBe(0n); await price(150);
  });

  it('runs a plan without the agent only while the owner allows it, inside the same limits', async () => {
    const x = await open(1000, true), plan = async (o = {}) => c.write(d.operator, x, D, 'trade', [(await make(o, agent, x)).t, '0x']); await plan(); expect(await revertName(plan({ amount: usd(501) }))).toBe('OverTradeLimit'); await c.write(owner, x, D, 'setPlans', [false]); expect(await revertName(plan())).toBe('BadSignature');
    await c.write(owner, x, D, 'setSigner', [user(4).address]); expect(await revertName(go({}, x))).toBe('BadSignature'); await c.write(owner, x, D, 'sellAllAndWithdraw', [owner.address, 0n]); expect(await bal(x)).toBe(0n);
  });

  it('closes even when a stranger leaves a speck of a token behind', async () => {
    await price(150); const x = await open(200), to = user(11).address; await go({ amount: usd(100) }, x); const h = (await state(x)).holdings[0]; await c.write(d.admin, d.stock, TestStock.abi, 'mint', [x, 2n]); await go({ buy: false, amount: h.units }, x);
    expect((await state(x)).holdings).toHaveLength(1); expect(await revertName(own('sellAllAndWithdraw', [to, usd(200)], x))).toBe('PriceTooFar'); await own('sellAllAndWithdraw', [to, 0n], x); expect((await state(x)).equity).toBe(0n); expect((await bal(to)) > usd(199.8)).toBe(true); expect(await bal(to, d.stock)).toBe(2n);
  });

  it('the admin can raise the cap and nothing else', async () => { expect(await revertName(c.write(owner, home, T, 'setMostPerDesk', [1n]))).toBe('NotAdmin'); await c.write(d.admin, home, T, 'setMostPerDesk', [usd(9000)]); expect(await c.read(home, T, 'mostPerDesk')).toBe(usd(9000)); await open(8000); });

  it('holds through 150 random moves: no trade loses more than its limit, and nothing leaves but to the owner', async () => {
    const x = await open(3000, false, lim({ perTrade: usd(400), daily: usd(100_000), slippageBps: 200, monthlyLossBps: 10_000 })), third = user(3).address, stranger = await bal(third); let seed = 11, feed = 150; const rnd = (n: number) => (seed = (seed * 1103515245 + 12345) % 2147483648) % n; await usdc('approve', [x, maxUint256], owner);
    for (let i = 0; i < 150; i++) {
      const k = rnd(9), s = await state(x), h = s.holdings[0]?.units ?? 0n;
      if (k === 0) { feed = Math.max(60, feed * (0.95 + rnd(100) / 1000)); await price(feed, feed * (0.97 + rnd(60) / 1000)); }
      else if (k === 1) await c.write(owner, x, D, 'withdraw', [d.usdc, BigInt(rnd(50_000_000) + 1), owner.address]).catch(() => {}); else if (k === 2) await c.write(owner, x, D, 'deposit', [BigInt(rnd(50_000_000) + 1)]).catch(() => {});
      else { const buy = k < 6; await go(buy ? { amount: BigInt(rnd(450_000_000) + 1) } : { buy: false, amount: (h * BigInt(rnd(100) + 1)) / 100n }, x).then(async () => { const a = await state(x); expect(a.equity * 10_000n >= s.equity * 10_000n - usd(400) * 201n).toBe(true); expect(a.putIn).toBe(s.putIn); expect(a.takenOut).toBe(s.takenOut); }, () => {}); }
      const a = await state(x); expect(a.cash).toBe(await bal(x)); expect(a.holdings.length).toBe((await bal(x, d.stock)) ? 1 : 0);
    }
    await price(feed); await c.write(owner, x, D, 'withdrawAll', [owner.address]); expect(await bal(x)).toBe(0n); expect(await bal(x, d.stock)).toBe(0n); expect(await bal(third)).toBe(stranger); expect(await bal(markets)).toBe(0n); expect(await bal(markets, d.stock)).toBe(0n); void zeroAddress;
  }, 120_000);
});
