import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { encodeFunctionData, zeroHash, type Address, type Hex } from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { RovixSharesV2Abi as H, RovixVaultV2Abi as K } from '../contracts/abi';
import { RovixSharesV2Bytecode } from '../contracts/abi/bytecode';
import { startChain, deployProtocol, openAccount, user, usd, revertName, events, paymentTypes, TestFeed, TestPool, TestStock, RovixAccountAbi as A, type Chain, type Deployment } from './chain';

/** House Money in the contract: agents spend what a stock has gained, and never what is under the owner's line. One share starts at $150. */
let c: Chain, d: Deployment, hub: Address, snap: Hex, acct: Address, vault: Address, key: ReturnType<typeof privateKeyToAccount>, two: typeof key;
const owner = user(2), stranger = user(3), payee = user(4).address, UNIT = 10n ** 8n, big = { perPayment: usd(50_000), daily: usd(500_000), monthly: usd(900_000), approvedPayeesOnly: false, modelsDaily: usd(5_000) };
const held = (a: Address, t = d.stock) => c.read<bigint>(t, TestStock.abi, 'balanceOf', [a]), now = async () => (await c.pub.getBlock()).timestamp;
const price = async (p: number) => { const x = BigInt(Math.round(p * 1e8)); await c.write(d.admin, d.feed, TestFeed.abi, 'set', [x, await now()]); await c.write(d.admin, d.pool, TestPool.abi, 'set', [x, false]); };
const add = (units: bigint) => c.write(d.admin, d.stock, TestStock.abi, 'mint', [vault, units]), draw = (keep: bigint, from = owner) => c.write(from, vault, K, 'setLine', [d.stock, keep]);
const gains = async () => { const [keep, worth, added, since] = (await c.read(vault, K, 'gains', [d.stock])) as bigint[]; return { keep, worth, added, since }; };
let n = 0n;
async function pay(amount: bigint, o: { inStock?: boolean; agent?: bigint; from?: any } = {}) {
  const k = o.agent === 2n ? two : key, m = { agentId: o.agent ?? 1n, payee, amount, maxFee: (amount * 150n) / 10_000n, nonce: ++n, deadline: (await now()) + 6000n, ref: zeroHash, stock: d.stock, maxIn: 10n ** 15n, inStock: o.inStock ?? false } as any;
  const sig = await k.signTypedData({ domain: { name: 'Rovix Vault', version: '1', chainId: 31337, verifyingContract: vault }, types: { SharePayment: [...paymentTypes.Payment, { name: 'stock', type: 'address' }, { name: 'maxIn', type: 'uint256' }, { name: 'inStock', type: 'bool' }] }, primaryType: 'SharePayment', message: m });
  return c.write(o.from ?? stranger, vault, K, 'pay', [m, 0n, sig]);
}
const ai = (amount: bigint) => c.write(d.operator, hub, H, 'chargeModels', [[{ vault, agentId: 1n, stock: d.stock, amount, nonce: ++n }]]);

beforeAll(async () => {
  c = await startChain(); d = await deployProtocol(c); hub = await c.deploy(d.admin, H, RovixSharesV2Bytecode, [d.protocol, [{ token: d.stock, pool: d.pool, feed: d.feed }]]);
  acct = await openAccount(c, d, owner, usd(1000)); key = privateKeyToAccount(generatePrivateKey()); two = privateKeyToAccount(generatePrivateKey());
  for (const k of [key, two]) await c.write(owner, acct, A, 'createAgent', [k.address, big, 0n, []]);
  vault = await c.read<Address>(hub, H, 'vaultOf', [acct]); await add(10n * UNIT); await c.write(owner, hub, H, 'openWith', [acct, 1n, [d.stock], [10n ** 15n]]); await c.write(owner, vault, K, 'setBudgets', [2n, [d.stock], [10n ** 15n]]);
  snap = await c.test.snapshot();
});
afterAll(() => c?.stop());
beforeEach(async () => { await c.test.revert({ id: snap }); snap = await c.test.snapshot(); });

describe('the line', () => {
  it('lets an agent spend the gain and nothing under it', async () => {
    await draw(usd(1500)); expect(await revertName(pay(usd(1)))).toBe('BelowLine'); expect(await revertName(pay(1n))).toBe('BelowLine');
    await price(156); expect(await gains()).toMatchObject({ keep: usd(1500), worth: usd(1560), added: 0n }); expect(await revertName(pay(usd(60)))).toBe('BelowLine'); // The fee is on top.
    await pay(usd(40)); await pay(usd(19), { inStock: true }); expect((await gains()).worth).toBeGreaterThanOrEqual(usd(1500)); expect(await revertName(pay(usd(2)))).toBe('BelowLine');
    await price(150); expect(await revertName(pay(1n))).toBe('BelowLine'); await price(160); expect(await revertName(pay(usd(50)))).toBe('BelowLine'); await pay(usd(35)); // Stops below the line, and starts again above it.
  });
  it('counts what a sale really cost, so a poor price never eats into the line', async () => { await draw(usd(1500)); await price(156); await c.write(d.admin, d.pool, TestPool.abi, 'set', [152n * UNIT, false]); expect(await revertName(pay(usd(59)))).toBe('BelowLine'); await pay(usd(55)); expect((await gains()).worth).toBeGreaterThanOrEqual(usd(1500)); });
  it('is one line for all agents together', async () => { await draw(usd(1500)); await price(156); await pay(usd(40)); expect(await revertName(pay(usd(40), { agent: 2n }))).toBe('BelowLine'); await pay(usd(18), { agent: 2n }); });
  it('holds for AI bills too, which are skipped and not forced', async () => { await draw(usd(1500)); await price(151); const r = await ai(usd(11)); expect(events(r, H).map((x: any) => x.eventName)).toEqual(['PaymentFailed']); const was = await held(vault); expect(events(await ai(usd(5)), H).map((x: any) => x.eventName)).toEqual(['ModelsPaid']); expect(await held(vault)).toBeLessThan(was); });
  it('changes nothing for a stock without one', async () => { await pay(usd(1000)); expect(await gains()).toMatchObject({ keep: 0n, since: 0n }); });
  it('can only be moved by the owner, who can also take it away', async () => {
    for (const w of [stranger, d.operator, d.admin]) expect(await revertName(draw(usd(1), w))).toBe('NotOwner'); expect(await revertName(c.write(stranger, hub, H, 'recordLine', [d.stock, 1n]))).toBe('NotAVault');
    expect(events(await draw(usd(1500)), H)[0]).toMatchObject({ eventName: 'LineSet', args: { account: acct, keep: usd(1500) } }); await draw(0n); await pay(usd(100)); expect(await revertName(draw(2n ** 200n))).toBe('TooLarge');
  });
});

describe('stock that comes and goes', () => {
  it('never takes stock that was added for a gain', async () => {
    await draw(usd(1500)); await add(10n * UNIT); expect(await gains()).toMatchObject({ worth: usd(3000), added: 10n * UNIT }); expect((await gains()).keep).toBe(usd(3000) + 1n); expect(await revertName(pay(usd(1)))).toBe('BelowLine');
    await c.write(stranger, vault, K, 'countAdded', [d.stock]); expect((await gains()).added).toBe(0n); await price(153); await pay(usd(58)); expect(await revertName(pay(usd(2)))).toBe('BelowLine');
  });
  it('counts it at the price when it is counted, once', async () => { await draw(usd(1500)); await add(10n * UNIT); await c.write(stranger, vault, K, 'countAdded', [d.stock]); await price(165); await c.write(stranger, vault, K, 'countAdded', [d.stock]); expect((await gains()).keep).toBe(usd(3000) + 1n); await pay(usd(290)); });
  it('lowers the line with a withdrawal, in proportion', async () => {
    await draw(usd(1500)); await price(180); await c.write(owner, vault, K, 'withdraw', [d.stock, owner.address, 5n * UNIT]); expect(await gains()).toMatchObject({ keep: usd(750), worth: usd(900), added: 0n }); await pay(usd(147)); expect(await revertName(pay(usd(1)))).toBe('BelowLine');
    await c.write(owner, vault, K, 'withdraw', [d.stock, owner.address, await held(vault)]); expect((await gains()).keep).toBe(0n); await add(UNIT); expect(await revertName(pay(usd(1)))).toBe('BelowLine'); // Empty and filled again: all of it is new.
  });
  it('never blocks a withdrawal, whatever the price feed does', async () => {
    await draw(usd(1500)); await add(UNIT); await c.write(d.admin, d.feed, TestFeed.abi, 'set', [0n, 0n]); await c.write(owner, vault, K, 'withdraw', [d.stock, owner.address, UNIT]);
    await c.write(d.admin, hub, H, 'unlist', [d.stock]); await c.write(owner, vault, K, 'withdraw', [d.stock, owner.address, await held(vault)]); expect(await held(vault)).toBe(0n);
  });
  it('stays where it is when stock leaves another way, which can only hold agents back', async () => { await draw(usd(1500)); await price(180); await c.write(owner, vault, K, 'act', [d.stock, 0n, encodeFunctionData({ abi: TestStock.abi, functionName: 'transfer', args: [owner.address, 5n * UNIT] })]); expect((await gains()).keep).toBe(usd(1500)); expect(await revertName(pay(usd(1)))).toBe('BelowLine'); });
});

it('keeps its promise through hundreds of random moves', async () => {
  let seed = 7; const rnd = (k: number) => { seed = (seed * 1103515245 + 12345) % 2147483648; return Math.floor((seed / 2147483648) * k); }; let p = 150, paid = 0, refused = 0; await draw(usd(1500));
  for (let i = 0; i < 700; i++) {
    const was = await gains(), had = await held(vault), what = rnd(10);
    if (what < 3) { p = Math.max(20, Math.min(900, p * (0.9 + rnd(220) / 1000))); await price(p); expect((await gains()).keep >= was.keep || was.added > 0n).toBe(true); }
    else if (what < 7) {
      const spare = was.worth > was.keep ? was.worth - was.keep : 0n, amount = rnd(3) ? (spare * BigInt(1 + rnd(1200))) / 1000n + 1n : BigInt(1 + rnd(400_000_000)), r = await revertName(what === 6 ? pay(amount, { agent: 2n }) : pay(amount, { inStock: what === 5 })).catch((e) => String(e)), after = await gains();
      if ((await held(vault)) < had) { paid++; expect(after.worth).toBeGreaterThanOrEqual(after.keep); expect(after.keep).toBeGreaterThanOrEqual(was.keep); expect(amount).toBeLessThanOrEqual(spare); } else { refused++; expect(['BelowLine', 'OverDailyLimit', 'OverMonthlyLimit', 'OverPerPaymentLimit']).toContain(r); }
    } else if (what === 7) { await add(BigInt(1 + rnd(200_000_000))); expect((await gains()).keep).toBeGreaterThan(was.keep); }
    else if (what === 8 && had > 2n) { const out = (had * BigInt(1 + rnd(300))) / 1000n + 1n; await c.write(owner, vault, K, 'withdraw', [d.stock, owner.address, out]); const g = await gains(), share = (x: bigint) => (x * (had - out)) / had; expect(g.keep).toBeGreaterThanOrEqual(share(was.keep) - 1n); }
    else if (what === 9) { if (rnd(4) === 0) await draw(was.worth + 1n); else await c.write(stranger, vault, K, 'countAdded', [d.stock]); }
  }
  expect(paid).toBeGreaterThan(40); expect(refused).toBeGreaterThan(40);
}, 300_000);
