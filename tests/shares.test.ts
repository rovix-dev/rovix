import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { encodeFunctionData, parseEther, toHex, zeroAddress, zeroHash, type Address, type Hex } from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { RovixSharesAbi as H, RovixVaultAbi as K } from '../contracts/abi';
import { RovixSharesBytecode } from '../contracts/abi/bytecode';
import { startChain, deployProtocol, openAccount, user, usd, revertName, events, paymentTypes, TestFeed, TestPool, TestStock, TestUSDC, RovixAccountAbi as A, RovixProtocolAbi as P, RovixSettlementAbi, type Chain, type Deployment } from './chain';

/** Paying from a vault of stocks, and everything someone might try against it. One share is $150. */
let c: Chain, d: Deployment, hub: Address, snap: Hex;
const owner = user(2), stranger = user(3), payee = user(4).address, UNIT = 10n ** 8n, ZERO = zeroAddress;
beforeAll(async () => { c = await startChain(); d = await deployProtocol(c); hub = await c.deploy(d.admin, H, RovixSharesBytecode, [d.protocol, [{ token: d.stock, pool: d.pool, feed: d.feed }]]); snap = await c.test.snapshot(); });
afterAll(() => c?.stop());
beforeEach(async () => { await c.test.revert({ id: snap }); snap = await c.test.snapshot(); });

const types = { SharePayment: [...paymentTypes.Payment, { name: 'stock', type: 'address' }, { name: 'maxIn', type: 'uint256' }, { name: 'inStock', type: 'bool' }] } as const;
const limits = (perPayment = 50, daily = 100, monthly = 300, approvedPayeesOnly = false, ai = 0) => ({ perPayment: usd(perPayment), daily: usd(daily), monthly: usd(monthly), approvedPayeesOnly, modelsDaily: usd(ai) });
const held = (a: Address, t = d.stock) => c.read<bigint>(t, TestStock.abi, 'balanceOf', [a]), cash = (a: Address) => held(a, d.usdc), now = async () => (await c.pub.getBlock()).timestamp;
type Key = ReturnType<typeof privateKeyToAccount>;
async function setup(l = limits(), shares = 10n * UNIT, budget = 4n * UNIT) {
  const acct = await openAccount(c, d, owner, usd(1000)), key = privateKeyToAccount(generatePrivateKey());
  await c.write(owner, acct, A, 'createAgent', [key.address, l, usd(500), []]);
  const vault = await c.read<Address>(hub, H, 'vaultOf', [acct]); await c.write(d.admin, d.stock, TestStock.abi, 'mint', [vault, shares]); // Sent before it is opened, on purpose.
  await c.write(owner, hub, H, 'openWith', [acct, 1n, [d.stock], [budget]]);
  return { acct, key, vault };
}
let n = 0n;
async function sign(vault: Address, key: Key, o: Record<string, any> = {}) {
  const amount: bigint = o.amount ?? usd(30), m = { agentId: 1n, payee, amount, maxFee: (amount * 150n) / 10_000n, nonce: ++n, deadline: (await now()) + 600n, ref: zeroHash, stock: d.stock, maxIn: 10n * UNIT, inStock: true, ...o } as any;
  return { m, sig: await key.signTypedData({ domain: { name: 'Rovix Vault', version: '1', chainId: 31337, verifyingContract: vault }, types, primaryType: 'SharePayment', message: m }) };
}
const pay = (vault: Address, s: { m: any; sig: Hex }, from: any = stranger) => c.write(from, vault, K, 'pay', [s.m, 0n, s.sig]);
const settle = (vault: Address, s: { m: any; sig: Hex }, fee = s.m.maxFee) => c.write(d.operator, hub, H, 'settle', [[{ vault, payment: s.m, fee, signature: s.sig }]]);

describe('paying in the stock itself', () => {
  it('hands over shares worth the bill, takes the fee in shares, and announces it once', async () => {
    const { acct, key, vault } = await setup(), s = await sign(vault, key, { ref: toHex(7, { size: 32 }) }), r = await settle(vault, s);
    expect(await held(payee)).toBe(20_000_000n); // $30 at $150.
    expect(await held(hub)).toBe(300_000n); expect(await held(vault)).toBe(10n * UNIT - 20_300_000n); expect(await cash(payee)).toBe(0n);
    expect(await c.read(vault, K, 'budget', [1n, d.stock])).toBe(4n * UNIT - 20_300_000n);
    const e = events(r, H); expect(e.map((x: any) => x.eventName)).toEqual(['Paid']); expect(e[0].args).toMatchObject({ account: acct, agentId: 1n, payee, paid: { amount: usd(30), fee: usd(0.45), units: 20_300_000n, feeUnits: 300_000n, inStock: true } });
    expect(await revertName(pay(vault, s))).toBe('NonceAlreadyUsed');
  });
  it('rounds the smallest bill up, never down to nothing', async () => {
    const { key, vault } = await setup(); await settle(vault, await sign(vault, key, { amount: 1n, maxFee: 0n })); expect(await held(payee)).toBe(1n); // Two thirds of a hundred-millionth of a share.
  });
  it('turns collected fees into USDC for the revenue contract, and only near the feed price', async () => {
    const { key, vault } = await setup(); await settle(vault, await sign(vault, key)); expect(await revertName(c.write(stranger, hub, H, 'sellFees', [d.stock]))).toBe('NotOperator');
    await c.write(d.admin, d.pool, TestPool.abi, 'set', [146n * UNIT, false]); expect(await revertName(c.write(d.operator, hub, H, 'sellFees', [d.stock]))).toBe('PriceTooFar');
    await c.write(d.admin, d.pool, TestPool.abi, 'set', [150n * UNIT, false]); const was = await cash(d.revenue); await c.write(d.operator, hub, H, 'sellFees', [d.stock]); expect((await cash(d.revenue)) - was).toBe(usd(0.45)); expect(await held(hub)).toBe(0n);
  });
});

describe('paying USDC from a stock', () => {
  it('sells just enough, pays the payee in USDC, and leaves nothing behind', async () => {
    const { key, vault } = await setup(), was = await cash(d.revenue); await settle(vault, await sign(vault, key, { inStock: false }));
    expect([await cash(payee), (await cash(d.revenue)) - was, await cash(vault), await held(hub), await cash(hub)]).toEqual([usd(30), usd(0.45), 0n, 0n, 0n]);
    expect(await held(vault)).toBe(10n * UNIT - 20_300_000n); expect(await c.read(d.stock, TestStock.abi, 'allowance', [vault, hub])).toBe(0n);
  });
  it('refuses a pool that is far from the feed, pays short, or asks for more', async () => {
    const { key, vault } = await setup();
    await c.write(d.admin, d.pool, TestPool.abi, 'set', [140n * UNIT, false]); expect(await revertName(pay(vault, await sign(vault, key, { inStock: false })))).toBe('PriceTooFar');
    await c.write(d.admin, d.pool, TestPool.abi, 'set', [150n * UNIT, true]); expect(await revertName(pay(vault, await sign(vault, key, { inStock: false })))).toBe('StockSoldShort');
  });
  it('lets nobody but the listed pool ask for payment, and a stranger can only sell their own', async () => {
    const { vault } = await setup(); expect(await revertName(c.write(stranger, hub, H, 'uniswapV3SwapCallback', [1n, 0n, '0x']))).toBe('NotThePool');
    const was = await held(vault); await expect(c.write(stranger, hub, H, 'buyUsdc', [d.stock, usd(1), UNIT, 300n])).rejects.toThrow(); expect(await held(vault)).toBe(was);
  });
});

describe('the account stays in charge', () => {
  it('counts what the account already spent against the same limits', async () => {
    const { acct, key, vault } = await setup(limits(50, 100, 300)), amount = usd(45), m = { agentId: 1n, payee, amount, maxFee: usd(0.675), nonce: ++n, deadline: (await now()) + 600n, ref: zeroHash };
    const sig = await key.signTypedData({ domain: { name: 'Rovix Account', version: '1', chainId: 31337, verifyingContract: acct }, types: paymentTypes, primaryType: 'Payment', message: m }); await c.write(stranger, acct, A, 'pay', [m, 0n, sig]);
    await pay(vault, await sign(vault, key, { amount: usd(45) })); expect(await revertName(pay(vault, await sign(vault, key, { amount: usd(10) })))).toBe('OverDailyLimit');
    await c.test.increaseTime({ seconds: 86_400 }); await c.test.mine({ blocks: 1 }); await c.write(d.admin, d.feed, TestFeed.abi, 'set', [150n * UNIT, await now()]); await pay(vault, await sign(vault, key, { amount: usd(45) }));
  });
  it('keeps the payment, day and 30-day limits by itself too', async () => {
    const { key, vault } = await setup(limits(50, 60, 70)); expect(await revertName(pay(vault, await sign(vault, key, { amount: usd(50) })))).toBe('OverPerPaymentLimit'); // The fee counts.
    await pay(vault, await sign(vault, key, { amount: usd(40) })); expect(await revertName(pay(vault, await sign(vault, key, { amount: usd(25) })))).toBe('OverDailyLimit');
    const day = (await now()) / 86_400n, left = 30n - (day % 30n); if (left > 1n) { await c.test.increaseTime({ seconds: 86_400 }); await c.test.mine({ blocks: 1 }); await c.write(d.admin, d.feed, TestFeed.abi, 'set', [150n * UNIT, await now()]); expect(await revertName(pay(vault, await sign(vault, key, { amount: usd(40) })))).toBe('OverMonthlyLimit'); }
  });
  it('stops with the account: frozen, suspended, closed, a new key, payees and a paused protocol', async () => {
    const { acct, key, vault } = await setup(), before = await sign(vault, key), own = (fn: string, args: unknown[]) => c.write(owner, acct, A, fn, args);
    await own('setFrozen', [true]); expect(await revertName(pay(vault, before))).toBe('AccountFrozen'); await own('setFrozen', [false]);
    await own('suspendAgent', [1n]); expect(await revertName(pay(vault, before))).toBe('AgentNotActive'); await own('resumeAgent', [1n]);
    await own('setLimits', [1n, limits(50, 100, 300, true)]); expect(await revertName(pay(vault, before))).toBe('PayeeNotApproved'); await own('setPayees', [1n, [payee], true]);
    await c.write(d.admin, d.protocol, P, 'setPaused', [true]); expect(await revertName(pay(vault, before))).toBe('ProtocolPaused'); await c.write(d.admin, d.protocol, P, 'setPaused', [false]);
    const next = privateKeyToAccount(generatePrivateKey()); await own('changeSigner', [1n, next.address]); expect(await revertName(pay(vault, before))).toBe('BadSignature'); await pay(vault, await sign(vault, next));
    await own('disableAgent', [1n]); expect(await revertName(pay(vault, await sign(vault, next)))).toBe('AgentNotActive'); expect(await revertName(pay(vault, await sign(vault, next, { agentId: 2n })))).toBe('AgentNotActive');
  });
  it('follows the account to a new owner', async () => {
    const { acct, vault } = await setup(); await c.write(owner, acct, A, 'transferOwnership', [stranger.address]); await c.write(stranger, acct, A, 'acceptOwnership');
    expect(await revertName(c.write(owner, vault, K, 'withdraw', [d.stock, owner.address, 1n]))).toBe('NotOwner'); await c.write(stranger, vault, K, 'withdraw', [d.stock, stranger.address, UNIT]); expect(await held(stranger.address)).toBe(UNIT);
  });
});

describe('what an agent or a stranger cannot do', () => {
  it('nothing beyond the budget, what was signed, or a listed stock with a live price', async () => {
    const { key, vault } = await setup(limits(1000, 10_000, 30_000)), other = await c.deploy(d.admin, TestStock.abi, TestStock.bytecode);
    expect(await revertName(pay(vault, await sign(vault, key, { amount: usd(700) })))).toBe('OverStockBudget'); expect(await revertName(pay(vault, await sign(vault, key, { maxIn: 20_000_000n })))).toBe('OverStockBudget'); expect(await revertName(pay(vault, await sign(vault, key, { maxIn: 0n })))).toBe('OverStockBudget');
    expect(await revertName(pay(vault, await sign(vault, key, { stock: other })))).toBe('OverStockBudget'); await c.write(owner, vault, K, 'setBudgets', [1n, [other], [UNIT]]); expect(await revertName(pay(vault, await sign(vault, key, { stock: other })))).toBe('NotListed');
    const s = await sign(vault, key); for (const change of [{ amount: usd(29), maxFee: usd(0.45) }, { payee: stranger.address }, { inStock: false }, { maxIn: 11n * UNIT }, { maxFee: usd(9) }, { stock: d.usdc }, { nonce: 12_345n }, { deadline: s.m.deadline + 1n }, { ref: toHex(1, { size: 32 }) }, { agentId: 2n }]) expect(await revertName(pay(vault, { ...s, m: { ...s.m, ...change } }))).toMatch(/BadSignature|AgentNotActive/);
    expect(await revertName(pay(vault, await sign(vault, privateKeyToAccount(generatePrivateKey()))))).toBe('BadSignature'); expect(await revertName(pay(vault, await sign(vault, key, { deadline: 1n })))).toBe('PaymentExpired');
    for (const to of [ZERO, vault, await c.read<Address>(vault, K, 'account')]) expect(await revertName(pay(vault, await sign(vault, key, { payee: to })))).toBe('ZeroAddress');
    await c.write(d.admin, d.feed, TestFeed.abi, 'set', [150n * UNIT, (await now()) - 5n * 86_400n]); expect(await revertName(pay(vault, await sign(vault, key)))).toBe('StalePrice'); await c.write(d.admin, d.feed, TestFeed.abi, 'set', [0n, await now()]); expect(await revertName(pay(vault, await sign(vault, key)))).toBe('StalePrice');
  });
  it('a signature for one vault is worth nothing at another', async () => {
    const { key, vault } = await setup(), acct2 = await openAccount(c, d, stranger, 0n); await c.write(stranger, acct2, A, 'createAgent', [key.address, limits(), 0n, []]); await c.write(stranger, hub, H, 'open', [acct2]); const v2 = await c.read<Address>(hub, H, 'vaultOf', [acct2]);
    await c.write(d.admin, d.stock, TestStock.abi, 'mint', [v2, UNIT]); await c.write(stranger, v2, K, 'setBudgets', [1n, [d.stock], [UNIT]]); expect(await revertName(pay(v2, await sign(vault, key)))).toBe('BadSignature');
  });
  it('the fee is ours to lower and nobody’s to raise', async () => {
    const { key, vault } = await setup(); await settle(vault, await sign(vault, key), 0n); expect(await held(hub)).toBe(0n);
    const r = await settle(vault, await sign(vault, key, { maxFee: usd(9) }), usd(1)); expect(events(r, H)[0].eventName).toBe('PaymentFailed');
    await c.write(stranger, vault, K, 'pay', [(await sign(vault, key)).m, 0n, '0x']).catch(() => {}); const s = await sign(vault, key); await c.write(stranger, vault, K, 'pay', [s.m, 0n, s.sig]); expect(await held(hub)).toBe(300_000n);
    expect(await revertName(c.write(stranger, hub, H, 'settle', [[]]))).toBe('NotOperator');
  });
  it('owner things are only the owner’s', async () => {
    const { acct, vault } = await setup(); for (const [fn, args] of [['setBudgets', [1n, [d.stock], [UNIT]]], ['withdraw', [d.stock, payee, 1n]], ['act', [d.usdc, 0n, '0x']], ['cancelNonce', [1n, 1n]], ['setSlippage', [100]]] as [string, unknown[]][]) for (const who of [stranger, d.operator, d.admin]) expect(await revertName(c.write(who, vault, K, fn, args))).toBe('NotOwner');
    expect(await revertName(c.write(stranger, hub, H, 'openWith', [acct, 1n, [], []]))).toBe('NotOwner'); expect(await revertName(c.write(stranger, vault, K, 'open', [stranger.address]))).toBe('AlreadyOpened'); expect(await revertName(c.write(stranger, await c.read<Address>(hub, H, 'vaultImplementation'), K, 'open', [stranger.address]))).toBe('AlreadyOpened');
    expect(await revertName(c.write(stranger, hub, H, 'open', [stranger.address]))).toBe('NotAnAccount'); await expect(c.write(stranger, hub, H, 'open', [acct])).rejects.toThrow();
  });
  it('an owner cannot make the hub announce a payment that never happened', async () => {
    const { acct, vault } = await setup(), paid = { ref: zeroHash, amount: usd(1000), fee: 0n, stock: d.stock, units: 1n, feeUnits: 0n, inStock: true, nonce: 99n };
    for (const who of [stranger, owner]) expect(await revertName(c.write(who, hub, H, 'record', [1n, payee, paid]))).toBe('NotAVault');
    const data = encodeFunctionData({ abi: H, functionName: 'record', args: [1n, payee, paid] }); expect(await revertName(c.write(owner, vault, K, 'act', [hub, 0n, data]))).toBe('NotAllowed'); expect(await revertName(c.write(owner, vault, K, 'act', [vault, 0n, '0x']))).toBe('NotAllowed'); expect(await revertName(c.write(owner, vault, K, 'act', [payee, 0n, '0x']))).toBe('NotAllowed'); void acct;
  });
});

describe('getting things out, whatever happens', () => {
  it('stocks, USDC and ETH come out while frozen and paused, and rights given to the vault can be passed on', async () => {
    const { acct, vault } = await setup(); await c.write(d.admin, d.usdc, TestUSDC.abi, 'mint', [vault, usd(5)]); await c.wait(await c.wallet(stranger).sendTransaction({ to: vault, value: parseEther('0.5') } as any));
    await c.write(owner, acct, A, 'setFrozen', [true]); await c.write(d.admin, d.protocol, P, 'setPaused', [true]); await c.write(d.admin, hub, H, 'unlist', [d.stock]);
    for (const [t, a] of [[d.stock, 10n * UNIT], [d.usdc, usd(5)], [ZERO, parseEther('0.5')]] as [Address, bigint][]) await c.write(owner, vault, K, 'withdraw', [t, payee, a]);
    expect([await held(payee), await cash(payee), await c.pub.getBalance({ address: vault })]).toEqual([10n * UNIT, usd(5), 0n]); expect(await revertName(c.write(owner, vault, K, 'withdraw', [ZERO, ZERO, 1n]))).toBe('ZeroAddress');
    await c.write(owner, vault, K, 'act', [d.usdc, 0n, encodeFunctionData({ abi: TestUSDC.abi, functionName: 'approve', args: [stranger.address, 7n] })]); expect(await c.read(d.usdc, TestUSDC.abi, 'allowance', [vault, stranger.address])).toBe(7n);
  });
  it('a signed payment can be cancelled', async () => { const { key, vault } = await setup(), s = await sign(vault, key); await c.write(owner, vault, K, 'cancelNonce', [1n, s.m.nonce]); expect(await revertName(pay(vault, s))).toBe('NonceAlreadyUsed'); });
});

describe('the list of stocks', () => {
  it('a new one waits two days in the open, and starts exactly as announced', async () => {
    const token = await c.deploy(d.admin, TestStock.abi, TestStock.bytecode), feed = await c.deploy(d.admin, TestFeed.abi, TestFeed.bytecode), pool = await c.deploy(d.admin, TestPool.abi, TestPool.bytecode, [token, d.usdc, d.usdc]), s = { token, pool, feed }, admin = (fn: string, x: any) => c.write(d.admin, hub, H, fn, [x]);
    expect(await revertName(c.write(stranger, hub, H, 'announce', [s]))).toBe('NotAdmin'); expect(await revertName(admin('start', s))).toBe('NotReady'); await admin('announce', s); expect(await revertName(admin('start', s))).toBe('NotReady');
    await c.test.increaseTime({ seconds: 2 * 86_400 + 5 }); await c.test.mine({ blocks: 1 }); expect(await revertName(admin('start', { ...s, feed: d.feed }))).toBe('NotReady'); expect(await revertName(admin('start', s))).toBe('StalePrice');
    await c.write(d.admin, feed, TestFeed.abi, 'set', [10n * UNIT, await now()]); await admin('start', s); expect((await c.read<Address[]>(hub, H, 'stocks')).map((x) => x.toLowerCase())).toEqual([d.stock, token].map((x) => x.toLowerCase())); expect(await revertName(admin('start', s))).toBe('NotReady'); expect(await c.read(hub, H, 'unitsFor', [token, usd(10)])).toBe(UNIT);
  });
  it('one already on it cannot be pointed elsewhere, only taken off', async () => {
    const other = await c.deploy(d.admin, TestFeed.abi, TestFeed.bytecode), s = { token: d.stock, pool: d.pool, feed: other }; await c.write(d.admin, other, TestFeed.abi, 'set', [1n, (await now()) + 3n * 86_400n]); await c.write(d.admin, hub, H, 'announce', [s]);
    await c.test.increaseTime({ seconds: 2 * 86_400 + 5 }); await c.test.mine({ blocks: 1 }); expect(await revertName(c.write(d.admin, hub, H, 'start', [s]))).toBe('BadListing');
    await c.write(d.admin, hub, H, 'unlist', [d.stock]); expect(await c.read(hub, H, 'stocks')).toEqual([]); expect(await revertName(c.write(stranger, hub, H, 'unlist', [d.stock]))).toBe('NotAdmin');
  });
});

describe('AI use paid from a stock', () => {
  const charge = (vault: Address, amount: bigint, o: any = {}) => c.write(d.operator, hub, H, 'chargeModels', [[{ vault, agentId: 1n, stock: d.stock, amount, nonce: ++n, ...o }]]), result = async (r: Promise<any>) => { const [e] = events(await r, H).slice(-1); return e.eventName as string; };
  it('goes to revenue in USDC, inside the daily AI limit, the other limits and the budget', async () => {
    const { acct, vault } = await setup(limits(50, 100, 300, false, 20)), was = await cash(d.revenue); expect(await result(charge(vault, usd(3), { nonce: 555n }))).toBe('ModelsPaid'); expect((await cash(d.revenue)) - was).toBe(usd(3)); expect(await held(vault)).toBe(10n * UNIT - 2_000_000n); expect(await cash(vault)).toBe(0n);
    expect(await result(charge(vault, usd(18)))).toBe('PaymentFailed'); expect(await result(charge(vault, usd(3), { nonce: 555n }))).toBe('PaymentFailed');
    await c.write(d.operator, d.settlement, RovixSettlementAbi, 'chargeModels', [[{ account: acct, agentId: 1n, amount: usd(10), nonce: 77n }]]); expect(await result(charge(vault, usd(8)))).toBe('PaymentFailed'); expect(await result(charge(vault, usd(7)))).toBe('ModelsPaid'); // 3 + 10 + 7 is the 20.
    await c.write(owner, vault, K, 'setBudgets', [1n, [d.stock], [0n]]); expect(await result(charge(vault, 1n))).toBe('PaymentFailed');
  });
  it('is off unless the owner turned AI on, and only the operator can ask', async () => {
    const { vault } = await setup(); expect(await result(charge(vault, usd(1)))).toBe('PaymentFailed'); expect(await revertName(c.write(stranger, hub, H, 'chargeModels', [[]]))).toBe('NotOperator'); for (const who of [stranger, owner, d.operator]) expect(await revertName(c.write(who, vault, K, 'chargeModels', [1n, d.stock, 1n, 1n]))).toBe('NotAllowed');
    expect(await revertName(c.write(owner, hub, H, 'recordModels', [1n, d.stock, 1n, 1n, 1n]))).toBe('NotAVault');
  });
});

it('random payments never move more than their dollars, budgets or signatures allow', async () => {
  const { key, vault } = await setup(limits(40, 200, 400), 10n * UNIT, 3n * UNIT); let spent = 0n, out = 0n, seed = 7; const rnd = (m: number) => (seed = (seed * 48_271) % 2_147_483_647) % m;
  for (let i = 0; i < 40; i++) {
    const price = BigInt(100 + rnd(100)) * UNIT; await c.write(d.admin, d.feed, TestFeed.abi, 'set', [price, await now()]); await c.write(d.admin, d.pool, TestPool.abi, 'set', [(price * BigInt(95 + rnd(10))) / 100n, false]);
    const amount = BigInt(1 + rnd(45_000_000)), s = await sign(vault, key, { amount, maxFee: (amount * 150n) / 10_000n, inStock: rnd(2) === 0, maxIn: BigInt(1 + rnd(40_000_000)) }), was = await held(vault), r = await settle(vault, s), e = events(r, H)[0], took = was - (await held(vault));
    if (e.eventName === 'Paid') { spent += amount + s.m.maxFee; out += took; expect(took).toBe(e.args.paid.units); expect(took <= s.m.maxIn).toBe(true); expect(took * price <= (((amount + s.m.maxFee) * 103n) / 100n + 2n) * 10n ** 10n + 3n * price).toBe(true); } else expect(took).toBe(0n);
  }
  expect(spent > 0n && spent <= usd(200)).toBe(true); expect(out <= 3n * UNIT).toBe(true); expect(await cash(vault)).toBe(0n);
}, 60_000);

it('what a payment costs in gas', async () => {
  const { key, vault } = await setup(limits(1000, 10_000, 30_000)); await settle(vault, await sign(vault, key)); const a = await settle(vault, await sign(vault, key)), b = await settle(vault, await sign(vault, key, { inStock: false })); console.log('gas in stock', a.gasUsed, 'sold', b.gasUsed); expect(a.gasUsed < 400_000n).toBe(true);
});
