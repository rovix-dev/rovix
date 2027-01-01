import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { decodeErrorResult, encodeFunctionData, encodePacked, keccak256, parseAbi, toHex, zeroAddress, zeroHash, type Address, type Hex } from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { RovixBuybackAbi, RovixStocksAbi } from '../contracts/abi';
import { RovixBuybackBytecode, RovixStocksBytecode } from '../contracts/abi/bytecode';
import { TestRouter, TestToken } from '../contracts/abi/test';
import {
  startChain, deployProtocol, openAccount, user, usd, revertName, events, paymentTypes, stockPaymentTypes, voucherTypes, TestFeed, TestPool, TestStock, type Chain, type Deployment,
  RovixAccountAbi as A, RovixProtocolAbi as P, RovixReserveAbi as R, RovixSettlementAbi as S, RovixRevenueAbi as V, TestUSDC,
} from './chain';

let c: Chain, d: Deployment, snap: Hex;
const owner = user(2), stranger = user(3), payee = user(4).address, payee2 = user(5).address;
beforeAll(async () => { c = await startChain(); d = await deployProtocol(c); snap = await c.test.snapshot(); });
afterAll(() => c?.stop());
beforeEach(async () => { await c.test.revert({ id: snap }); snap = await c.test.snapshot(); });

const limits = (perPayment = 50, daily = 100, monthly = 300, approvedPayeesOnly = false, models = false) => ({ perPayment: usd(perPayment), daily: usd(daily), monthly: usd(monthly), approvedPayeesOnly, modelsDaily: models ? usd(daily) : 0n });
const bal = (a: Address) => c.read<bigint>(d.usdc, TestUSDC.abi, 'balanceOf', [a]);
const agentOf = (acct: Address, id: bigint) => c.read(acct, A, 'getAgent', [id]);
const now = async () => (await c.pub.getBlock()).timestamp;

async function setup(l = limits(), alloc = usd(500), payees: Address[] = []) {
  const acct = await openAccount(c, d, owner);
  const key = privateKeyToAccount(generatePrivateKey());
  await c.write(owner, acct, A, 'createAgent', [key.address, l, alloc, payees]);
  return { acct, key };
}
let n = 0n;
async function sign(acct: Address, key: ReturnType<typeof privateKeyToAccount>, o: Partial<{ agentId: bigint; payee: Address; amount: bigint; maxFee: bigint; nonce: bigint; deadline: bigint; ref: Hex }> = {}) {
  const amount = o.amount ?? usd(10);
  const m = { agentId: 1n, payee, amount, maxFee: (amount * 150n) / 10000n, nonce: ++n, deadline: (await now()) + 600n, ref: zeroHash, ...o };
  const signature = await key.signTypedData({ domain: { name: 'Rovix Account', version: '1', chainId: 31337, verifyingContract: acct }, types: paymentTypes, primaryType: 'Payment', message: m });
  return { m, signature };
}
const settle = async (acct: Address, s: Awaited<ReturnType<typeof sign>>, fee = s.m.maxFee) => c.write(d.operator, d.settlement, S, 'settle', [[{ account: acct, payment: s.m, fee, signature: s.signature, stock: zeroAddress, maxIn: 0n }]]);
const pay = (acct: Address, s: Awaited<ReturnType<typeof sign>>, from: any = stranger) => c.write(from, acct, A, 'pay', [s.m, 0n, s.signature]);

describe('accounts', () => {
  it('opens at the predicted address and cannot be opened again', async () => {
    const predicted = await c.read(d.protocol, P, 'nextAccountAddress', [owner.address]);
    const acct = await openAccount(c, d, owner);
    expect(acct).toBe(predicted);
    expect(await c.read(acct, A, 'owner')).toBe(owner.address);
    expect(await revertName(c.write(stranger, acct, A, 'open', [stranger.address]))).toBe('AlreadyOpened');
    const impl = await c.read<Address>(d.protocol, P, 'accountImplementation');
    expect(await revertName(c.write(stranger, impl, A, 'open', [stranger.address]))).toBe('AlreadyOpened');
    expect(await openAccount(c, d, owner, 0n)).not.toBe(acct);
  });

  it('refuses every owner action from anyone else, including the admin, operator and the agent', async () => {
    const { acct, key } = await setup();
    await c.test.setBalance({ address: key.address, value: 10n ** 18n });
    const calls: [string, unknown[]][] = [
      ['createAgent', [payee, limits(), 0n, []]], ['setLimits', [1n, limits(1e6, 1e6, 1e6)]], ['setPayees', [1n, [payee], true]], ['setAllocation', [1n, usd(900)]],
      ['moveAllocation', [1n, 1n, 1n]], ['suspendAgent', [1n]], ['resumeAgent', [1n]], ['disableAgent', [1n]], ['changeSigner', [1n, payee]], ['cancelNonce', [1n, 1n]],
      ['withdraw', [payee, 1n]], ['setFrozen', [true]], ['withdrawToken', [d.usdc, payee, 1n]], ['setStockBudget', [1n, d.stock, 1n]], ['setSlippage', [100]], ['buyCredits', [1n]], ['redeemCredits', [1n]], ['allocateCredits', [1n, 1n]],
      ['requestCreditRelease', [payee, 1n]], ['completeCreditRelease', [payee]], ['transferOwnership', [payee]], ['multicall', [[]]],
    ];
    for (const who of [stranger, d.admin, d.operator, key]) for (const [fn, args] of calls) expect(await revertName(c.write(who as any, acct, A, fn, args)), `${fn} by ${who.address}`).toBe('NotOwner');
  });

  it('hands over ownership in two steps', async () => {
    const { acct } = await setup();
    await c.write(owner, acct, A, 'transferOwnership', [stranger.address]);
    expect(await c.read(acct, A, 'owner')).toBe(owner.address);
    expect(await revertName(c.write(user(6), acct, A, 'acceptOwnership'))).toBe('NotOwner');
    await c.write(stranger, acct, A, 'acceptOwnership');
    expect(await revertName(c.write(owner, acct, A, 'withdraw', [owner.address, 1n]))).toBe('NotOwner');
  });

  it('keeps allocated money out of withdrawals and never over-allocates', async () => {
    const { acct } = await setup();
    expect(await revertName(c.write(owner, acct, A, 'withdraw', [owner.address, usd(501)]))).toBe('NotEnoughUnallocated');
    expect(await revertName(c.write(owner, acct, A, 'setAllocation', [1n, usd(1001)]))).toBe('NotEnoughUnallocated');
    await c.write(owner, acct, A, 'withdraw', [owner.address, usd(500)]);
    expect(await bal(owner.address)).toBe(usd(500));
    expect(await c.read(acct, A, 'unallocated')).toBe(0n);
  });

  it('runs several owner actions in one transaction, all or nothing', async () => {
    const { acct } = await setup();
    const f = (functionName: any, args: any) => encodeFunctionData({ abi: A, functionName, args });
    await c.write(owner, acct, A, 'multicall', [[f('setLimits', [1n, limits(5)]), f('setAllocation', [1n, usd(20)]), f('withdraw', [owner.address, usd(980)])]]);
    expect((await agentOf(acct, 1n)).perPayment).toBe(usd(5));
    expect(await revertName(c.write(owner, acct, A, 'multicall', [[f('setLimits', [1n, limits(9)]), f('withdraw', [owner.address, usd(1)])]]))).toBe('NotEnoughUnallocated');
    expect((await agentOf(acct, 1n)).perPayment).toBe(usd(5));
  });

  it('moves allocation between agents without changing the total', async () => {
    const { acct } = await setup();
    await c.write(owner, acct, A, 'createAgent', [user(7).address, limits(), 0n, []]);
    await c.write(owner, acct, A, 'moveAllocation', [1n, 2n, usd(200)]);
    expect((await agentOf(acct, 1n)).allocation).toBe(usd(300));
    expect((await agentOf(acct, 2n)).allocation).toBe(usd(200));
    await c.write(owner, acct, A, 'moveAllocation', [1n, 1n, usd(100)]);
    expect((await agentOf(acct, 1n)).allocation).toBe(usd(300));
    expect(await c.read(acct, A, 'totalAllocated')).toBe(usd(500));
  });
});

describe('payments', () => {
  it('pays the payee, collects the fee and updates the budget', async () => {
    const { acct, key } = await setup();
    const ref = keccak256(toHex('order-1'));
    const r = await settle(acct, await sign(acct, key, { ref }));
    expect(await bal(payee)).toBe(usd(10)); expect(await bal(d.revenue)).toBe(usd(0.15));
    const a = await agentOf(acct, 1n);
    expect(a.allocation).toBe(usd(489.85)); expect(a.spentToday).toBe(usd(10.15)); expect(a.spentThisMonth).toBe(usd(10.15));
    const e = events(r, A).find((x) => x.eventName === 'PaymentSettled');
    expect(e.args).toMatchObject({ agentId: 1n, payee, ref, amount: usd(10), fee: usd(0.15) });
  });

  it('rejects a replayed payment, on this account and on another', async () => {
    const { acct, key } = await setup();
    const s = await sign(acct, key);
    await pay(acct, s);
    expect(await revertName(pay(acct, s))).toBe('NonceAlreadyUsed');
    const other = await openAccount(c, d, stranger);
    await c.write(stranger, other, A, 'createAgent', [key.address, limits(), usd(100), []]);
    expect(await revertName(pay(other, s))).toBe('BadSignature');
  });

  it('rejects any change to what was signed', async () => {
    const { acct, key } = await setup();
    const s = await sign(acct, key);
    for (const change of [{ amount: usd(9.999) , maxFee: usd(0.15) }, { payee: payee2 }, { maxFee: usd(1) }, { nonce: 999n }, { deadline: s.m.deadline + 1n }, { ref: keccak256('0x01') }])
      expect(await revertName(pay(acct, { ...s, m: { ...s.m, ...change } })), JSON.stringify(Object.keys(change))).toBe('BadSignature');
    expect(await revertName(pay(acct, await sign(acct, privateKeyToAccount(generatePrivateKey()))))).toBe('BadSignature');
  });

  it('enforces every limit, fee included, at the exact edge', async () => {
    const { acct, key } = await setup(limits(20.3, 40.6, 60.9), usd(500));
    expect(await revertName(pay(acct, await sign(acct, key, { amount: usd(20.000001), maxFee: usd(1) })))).toBe('OverPerPaymentLimit');
    await pay(acct, await sign(acct, key, { amount: usd(20) }));
    await pay(acct, await sign(acct, key, { amount: usd(20) }));
    expect(await revertName(pay(acct, await sign(acct, key, { amount: 1n })))).toBe('OverDailyLimit');
    const day = 86400n, t = await now(); const next = (t / day + 1n) * day;
    await c.test.setNextBlockTimestamp({ timestamp: next }); await c.test.mine({ blocks: 1 });
    if ((next / (30n * day)) === (t / (30n * day))) {
      await pay(acct, await sign(acct, key, { amount: usd(20) }));
      expect(await revertName(pay(acct, await sign(acct, key, { amount: 1n })))).toBe('OverMonthlyLimit');
    }
    await c.test.setNextBlockTimestamp({ timestamp: (t / (30n * day) + 1n) * 30n * day }); await c.test.mine({ blocks: 1 });
    await pay(acct, await sign(acct, key, { amount: usd(20) }));
  });

  it('stops at the allocation even when limits allow more', async () => {
    const { acct, key } = await setup(limits(100, 1000, 1000), usd(10.15));
    expect(await revertName(pay(acct, await sign(acct, key, { amount: usd(10.01) })))).toBe('OverAllocation');
    await pay(acct, await sign(acct, key, { amount: usd(10) }));
    expect((await agentOf(acct, 1n)).allocation).toBe(0n);
  });

  it('pays only approved payees when the owner asks for that', async () => {
    const { acct, key } = await setup(limits(50, 100, 300, true), usd(500), [payee]);
    expect(await revertName(pay(acct, await sign(acct, key, { payee: payee2 })))).toBe('PayeeNotApproved');
    await pay(acct, await sign(acct, key));
    await c.write(owner, acct, A, 'setPayees', [1n, [payee], false]);
    expect(await revertName(pay(acct, await sign(acct, key)))).toBe('PayeeNotApproved');
  });

  it('stops for suspend, freeze, pause, expiry, cancelled nonces and changed keys', async () => {
    const { acct, key } = await setup();
    const s = await sign(acct, key);
    await c.write(owner, acct, A, 'suspendAgent', [1n]); expect(await revertName(pay(acct, s))).toBe('AgentNotActive');
    await c.write(owner, acct, A, 'resumeAgent', [1n]);
    await c.write(owner, acct, A, 'setFrozen', [true]); expect(await revertName(pay(acct, s))).toBe('AccountFrozen');
    await c.write(owner, acct, A, 'withdraw', [owner.address, usd(1)]);
    await c.write(owner, acct, A, 'setFrozen', [false]);
    await c.write(d.admin, d.protocol, P, 'setPaused', [true]); expect(await revertName(pay(acct, s))).toBe('ProtocolPaused');
    await c.write(owner, acct, A, 'withdraw', [owner.address, usd(1)]);
    await c.write(d.admin, d.protocol, P, 'setPaused', [false]);
    await c.write(owner, acct, A, 'cancelNonce', [1n, s.m.nonce]); expect(await revertName(pay(acct, s))).toBe('NonceAlreadyUsed');
    expect(await revertName(pay(acct, await sign(acct, key, { deadline: (await now()) - 1n })))).toBe('PaymentExpired');
    const s2 = await sign(acct, key);
    await c.write(owner, acct, A, 'changeSigner', [1n, user(8).address]); expect(await revertName(pay(acct, s2))).toBe('BadSignature');
    expect(await revertName(c.write(owner, acct, A, 'createAgent', [key.address, limits(), 0n, []]))).toBe('SignerInUse');
  });

  it('closes an agent for good and returns its money', async () => {
    const { acct } = await setup();
    await c.write(owner, acct, A, 'disableAgent', [1n]);
    expect(await c.read(acct, A, 'unallocated')).toBe(usd(1000));
    for (const [fn, args] of [['resumeAgent', [1n]], ['setAllocation', [1n, 1n]], ['changeSigner', [1n, payee]]] as const) expect(await revertName(c.write(owner, acct, A, fn, [...args]))).toBe('AgentIsDisabled');
    expect(await revertName(c.write(owner, acct, A, 'suspendAgent', [9n]))).toBe('UnknownAgent');
  });

  it('caps the fee: settlement can charge less, nobody can charge more', async () => {
    const { acct, key } = await setup();
    await settle(acct, await sign(acct, key), 0n);
    expect(await bal(d.revenue)).toBe(0n);
    const greedy = await sign(acct, key, { maxFee: usd(5) });
    const r = await settle(acct, greedy, usd(5));
    expect(events(r, S).map((e) => e.eventName)).toEqual(['PaymentFailed']);
    expect(await bal(d.revenue)).toBe(0n);
    await c.write(stranger, acct, A, 'pay', [greedy.m, 0n, greedy.signature]);
    expect(await bal(d.revenue)).toBe(usd(0.15));
    expect(await revertName(c.write(d.admin, d.protocol, P, 'setStandardFee', [151]))).toBe('FeeTooHigh');
  });

  it('settles the good payments in a batch when others fail', async () => {
    const { acct, key } = await setup();
    const good = await sign(acct, key), bad = await sign(acct, key, { amount: usd(90) }), good2 = await sign(acct, key, { payee: payee2 });
    const item = (s: any, account = acct) => ({ account, payment: s.m, fee: s.m.maxFee, signature: s.signature, stock: zeroAddress, maxIn: 0n });
    const r = await c.write(d.operator, d.settlement, S, 'settle', [[item(good), item(bad), item(good, stranger.address), item(good), item(good2)]]);
    expect(events(r, S).filter((e) => e.eventName === 'PaymentFailed')).toHaveLength(3);
    expect(await bal(payee)).toBe(usd(10)); expect(await bal(payee2)).toBe(usd(10));
    expect(await revertName(c.write(stranger, d.settlement, S, 'settle', [[item(good)]]))).toBe('NotOperator');
  });

  it('refuses a batch sent with too little gas instead of skipping payments', async () => {
    const { acct, key } = await setup();
    const s = await sign(acct, key);
    const args = [[{ account: acct, payment: s.m, fee: s.m.maxFee, signature: s.signature, stock: zeroAddress, maxIn: 0n }]] as const;
    for (const gas of [120_000n, 200_000n, 300_000n]) await expect(c.pub.simulateContract({ account: d.operator, address: d.settlement, abi: S, functionName: 'settle', args, gas } as any)).rejects.toThrow();
    const r = await settle(acct, s); expect(await bal(payee)).toBe(usd(10));
    expect(Number(r.gasUsed)).toBeLessThan(230_000);
  });

  it('fails cleanly when the token refuses the transfer', async () => {
    const { acct, key } = await setup();
    await c.write(d.admin, d.usdc, TestUSDC.abi, 'setBlocked', [payee, true]);
    await settle(acct, await sign(acct, key));
    expect((await agentOf(acct, 1n)).allocation).toBe(usd(500));
    expect((await agentOf(acct, 1n)).spentToday).toBe(0n);
  });
});

describe('credits', () => {
  const vsign = (key: any, m: any) => key.signTypedData({ domain: { name: 'Rovix Reserve', version: '1', chainId: 31337, verifyingContract: d.reserve }, types: voucherTypes, primaryType: 'Voucher', message: m });
  async function credits() {
    const s = await setup();
    await c.write(owner, s.acct, A, 'buyCredits', [usd(100)]);
    await c.write(owner, s.acct, A, 'allocateCredits', [1n, usd(40)]);
    const voucher = async (amount: number, fee = amount * 0.015) => { const m = { holder: s.acct, signer: s.key.address, payee, amount: usd(amount), fee: usd(fee) }; return { m, signature: await vsign(s.key, m) }; };
    const claim = (v: any, amount: bigint, fee: bigint) => c.write(d.operator, d.settlement, S, 'claimCredits', [[{ voucher: v.m, amount, fee, signature: v.signature }]]);
    return { ...s, voucher, claim };
  }

  it('is backed one for one and redeems at 98%', async () => {
    const { acct } = await credits();
    expect(await c.read(d.reserve, R, 'backing')).toEqual([usd(100), usd(100)]);
    const before = await bal(acct);
    await c.write(owner, acct, A, 'redeemCredits', [usd(50)]);
    expect((await bal(acct)) - before).toBe(usd(49)); expect(await bal(d.revenue)).toBe(usd(1));
    expect(await c.read(d.reserve, R, 'backing')).toEqual([usd(50), usd(50)]);
    expect(await revertName(c.write(owner, acct, A, 'redeemCredits', [usd(11)]))).toBe('NotEnoughCredits');
  });

  it('collects a running total once, in parts, and never beyond it', async () => {
    const { voucher, claim } = await credits();
    const v = await voucher(20);
    await claim(v, usd(8), usd(0.12)); expect(await bal(payee)).toBe(usd(8));
    await claim(v, usd(12), usd(0.18)); expect(await bal(payee)).toBe(usd(20)); expect(await bal(d.revenue)).toBe(usd(0.3));
    const r = await claim(v, 1n, 0n); expect(events(r, S)[0].eventName).toBe('ClaimFailed'); expect(await bal(payee)).toBe(usd(20));
    expect(await c.read(d.reserve, R, 'backing')).toEqual([usd(79.7), usd(79.7)]);
  });

  it('needs both the agent and the settlement contract', async () => {
    const { voucher, claim, key, acct } = await credits();
    const v = await voucher(5);
    expect(await revertName(c.write(stranger, d.reserve, R, 'claim', [v.m, usd(5), 0n, v.signature]))).toBe('NotSettlement');
    const forged = { m: { ...v.m, amount: usd(30) }, signature: v.signature };
    expect(events(await claim(forged, usd(30), 0n), S)[0].eventName).toBe('ClaimFailed');
    expect(events(await claim(v, usd(5), usd(0.0751)), S)[0].eventName).toBe('ClaimFailed');
    const over = await voucher(50); expect(events(await claim(over, usd(50), 0n), S)[0].eventName).toBe('ClaimFailed');
    expect(await bal(payee)).toBe(0n);
    for (const fn of ['issue', 'redeem']) expect(await revertName(c.write(stranger, d.reserve, R, fn, [1n]))).toBe('NotAnAccount');
    void key; void acct;
  });

  it('gives providers a day to collect before credits are released', async () => {
    const { voucher, claim, acct, key } = await credits();
    const v = await voucher(10, 0);
    await c.write(owner, acct, A, 'requestCreditRelease', [key.address, usd(40)]);
    expect(await revertName(c.write(owner, acct, A, 'completeCreditRelease', [key.address]))).toBe('ReleaseNotReady');
    await claim(v, usd(10), 0n); expect(await bal(payee)).toBe(usd(10));
    await c.test.increaseTime({ seconds: 86401 }); await c.test.mine({ blocks: 1 });
    await c.write(owner, acct, A, 'completeCreditRelease', [key.address]);
    expect(await c.read(d.reserve, R, 'balanceOf', [acct])).toBe(usd(90));
    expect(await revertName(c.write(owner, acct, A, 'completeCreditRelease', [key.address]))).toBe('NothingToRelease');
  });
});

describe('receipts, revenue and assets', () => {
  it('anchors receipt roots that cannot be changed', async () => {
    const leaf = keccak256('0x1234'), other = keccak256('0x5678');
    const [a, b] = leaf < other ? [leaf, other] : [other, leaf];
    const root = keccak256(encodePacked(['bytes32', 'bytes32'], [a, b]));
    await c.write(d.operator, d.settlement, S, 'commitReceipts', [root, 2n]);
    expect(await c.read(d.settlement, S, 'verifyReceipt', [0n, leaf, [other]])).toBe(true);
    expect(await c.read(d.settlement, S, 'verifyReceipt', [0n, leaf, [leaf]])).toBe(false);
    expect(await c.read(d.settlement, S, 'verifyReceipt', [1n, leaf, [other]])).toBe(false);
    expect(await revertName(c.write(stranger, d.settlement, S, 'commitReceipts', [root, 2n]))).toBe('NotOperator');
  });

  it('splits net revenue 80/20 after recorded deductions, and holds shares until destinations exist', async () => {
    await c.write(d.admin, d.usdc, TestUSDC.abi, 'mint', [d.revenue, usd(110)]);
    expect(await revertName(c.write(d.admin, d.revenue, V, 'deduct', [payee, usd(10), '']))).toBe('ReasonRequired');
    await c.write(d.admin, d.revenue, V, 'deduct', [payee, usd(10), 'Gas for December']);
    expect(await revertName(c.write(stranger, d.revenue, V, 'split'))).toBe('NotAdmin');
    await c.write(d.admin, d.revenue, V, 'split');
    expect(await c.read(d.revenue, V, 'buybackShare')).toBe(usd(80)); expect(await c.read(d.revenue, V, 'liquidityShare')).toBe(usd(20));
    expect(await revertName(c.write(d.admin, d.revenue, V, 'deduct', [payee, 1n, 'late']))).toBe('NotEnoughUnsplit');
    await c.write(stranger, d.revenue, V, 'sendShares'); expect(await bal(d.revenue)).toBe(usd(100));
    await c.write(d.admin, d.revenue, V, 'setBuyback', [payee2]);
    expect(await revertName(c.write(d.admin, d.revenue, V, 'setBuyback', [payee]))).toBe('AlreadySet');
    await c.write(stranger, d.revenue, V, 'sendShares');
    expect(await bal(payee2)).toBe(usd(80)); expect(await bal(d.revenue)).toBe(usd(20));
  });

  it('buys and burns in one step with a slippage floor', async () => {
    const router = await c.deploy(d.admin, TestRouter.abi, TestRouter.bytecode);
    const token = await c.deploy(d.admin, TestToken.abi, TestToken.bytecode, ['T', 'T']);
    const bb = await c.deploy(d.admin, RovixBuybackAbi, RovixBuybackBytecode, [d.protocol, token, router]);
    await c.write(d.admin, token, TestToken.abi, 'mint', [router, 10n ** 24n]);
    await c.write(d.admin, d.usdc, TestUSDC.abi, 'mint', [bb, usd(80)]);
    await c.write(d.admin, router, TestRouter.abi, 'setRate', [10n ** 12n, 1n, false]);
    const path = encodePacked(['address', 'uint24', 'address'], [d.usdc, 3000, token]);
    const supply = await c.read<bigint>(token, TestToken.abi, 'totalSupply');
    expect(await revertName(c.write(stranger, bb, RovixBuybackAbi, 'buyAndBurn', [path, usd(80), 1n]))).toBe('NotAdmin');
    expect(await revertName(c.write(d.admin, bb, RovixBuybackAbi, 'buyAndBurn', [path, usd(80), 0n]))).toBe('MinimumRequired');
    expect(await revertName(c.write(d.admin, bb, RovixBuybackAbi, 'buyAndBurn', [encodePacked(['address', 'uint24', 'address'], [d.usdc, 3000, d.usdc]), usd(80), 1n]))).toBe('BadPath');
    await c.write(d.admin, bb, RovixBuybackAbi, 'buyAndBurn', [path, usd(80), 80n * 10n ** 18n]);
    expect(supply - (await c.read<bigint>(token, TestToken.abi, 'totalSupply'))).toBe(80n * 10n ** 18n);
    expect(await c.read(bb, RovixBuybackAbi, 'totalSpent')).toBe(usd(80));
  });

});

describe('paying from a stock', () => {
  const UNIT = 10n ** 8n, held = (a: Address) => c.read<bigint>(d.stock, TestStock.abi, 'balanceOf', [a]), budget = (acct: Address, id = 1n) => c.read<bigint>(acct, A, 'stockBudget', [id, d.stock]);
  async function holder(l = limits(200, 400, 900), alloc = 0n) {
    const s = await setup(l, alloc); await c.write(d.admin, d.stock, TestStock.abi, 'mint', [s.acct, 10n * UNIT]); await c.write(owner, s.acct, A, 'setStockBudget', [1n, d.stock, 4n * UNIT]); return s;
  }
  type S2 = { m: any; signature: Hex; stock: Address; maxIn: bigint };
  async function signStock(acct: Address, key: ReturnType<typeof privateKeyToAccount>, o: any = {}): Promise<S2> {
    const amount = o.amount ?? usd(30), { stock = d.stock, maxIn = 10n * UNIT, ...rest } = o;
    const m = { agentId: 1n, payee, amount, maxFee: (amount * 150n) / 10000n, nonce: ++n, deadline: (await now()) + 600n, ref: zeroHash, ...rest };
    return { m, stock, maxIn, signature: await key.signTypedData({ domain: { name: 'Rovix Account', version: '1', chainId: 31337, verifyingContract: acct }, types: stockPaymentTypes, primaryType: 'StockPayment', message: { ...m, stock, maxIn } }) };
  }
  const payS = (acct: Address, s: S2, from: any = stranger) => c.write(from, acct, A, 'payWithStock', [s.m, 0n, s.stock, s.maxIn, s.signature]);

  it('sells just enough, pays the payee USDC and leaves nothing behind', async () => {
    const { acct, key } = await holder(), s = await signStock(acct, key), before = await held(acct);
    const r = await c.write(d.operator, d.settlement, S, 'settle', [[{ account: acct, payment: s.m, fee: s.m.maxFee, signature: s.signature, stock: s.stock, maxIn: s.maxIn }]]);
    const spent = before - (await held(acct)), e = events(r, A).find((x) => x.eventName === 'StockSpent');
    expect(await bal(payee)).toBe(usd(30)); expect(await bal(d.revenue)).toBe(usd(0.45)); expect(await bal(acct)).toBe(usd(1000));
    expect(spent).toBe(20_300_000n); // $30.45 at $150 a share.
    expect(e.args).toMatchObject({ spent, usdc: usd(30.45) }); expect(await budget(acct)).toBe(4n * UNIT - spent);
    expect([await held(d.stocks), await bal(d.stocks)]).toEqual([0n, 0n]);
    expect(await c.read(d.stock, TestStock.abi, 'allowance', [acct, d.stocks])).toBe(0n);
    expect(await c.read(acct, A, 'unallocated')).toBe(usd(1000));
    expect(await revertName(payS(acct, s))).toBe('NonceAlreadyUsed');
  });

  it('counts against the same limits as every other payment', async () => {
    const { acct, key } = await holder(limits(50, 80, 900, true), usd(100));
    expect(await revertName(payS(acct, await signStock(acct, key)))).toBe('PayeeNotApproved');
    await c.write(owner, acct, A, 'setPayees', [1n, [payee], true]);
    expect(await revertName(payS(acct, await signStock(acct, key, { amount: usd(50) })))).toBe('OverPerPaymentLimit');
    await payS(acct, await signStock(acct, key, { amount: usd(40) }));
    expect(await revertName(pay(acct, await sign(acct, key, { amount: usd(45) })))).toBe('OverDailyLimit');
    await c.write(owner, acct, A, 'setFrozen', [true]); expect(await revertName(payS(acct, await signStock(acct, key)))).toBe('AccountFrozen');
  });

  it('never spends past the budget, what was signed, or what the account holds', async () => {
    const { acct, key } = await holder();
    expect(await revertName(payS(acct, await signStock(acct, key, { maxIn: 20_000_000n })))).toBe('PriceTooFar');
    await c.write(owner, acct, A, 'setStockBudget', [1n, d.stock, 10_000_000n]); expect(await revertName(payS(acct, await signStock(acct, key)))).toBe('PriceTooFar');
    await c.write(owner, acct, A, 'setStockBudget', [1n, d.stock, 0n]); expect(await revertName(payS(acct, await signStock(acct, key)))).toBe('OverStockBudget');
    await c.write(owner, acct, A, 'setStockBudget', [1n, d.stock, 4n * UNIT]); await c.write(owner, acct, A, 'withdrawToken', [d.stock, owner.address, 10n * UNIT]);
    expect(await revertName(payS(acct, await signStock(acct, key)))).toContain('0xe450d38c');
    expect(await held(owner.address)).toBe(10n * UNIT);
  });

  it('refuses a price far from the feed, a stale feed, and a pool that pays short', async () => {
    const { acct, key } = await holder(), price = (n: number, short = false) => c.write(d.admin, d.pool, TestPool.abi, 'set', [BigInt(n * 100) * 10n ** 6n, short]);
    await price(145); expect(await revertName(payS(acct, await signStock(acct, key)))).toBe('PriceTooFar'); // 3.4% below.
    await price(146); await payS(acct, await signStock(acct, key)); // 2.7% below.
    await c.write(owner, acct, A, 'setSlippage', [100]); expect(await revertName(payS(acct, await signStock(acct, key)))).toBe('PriceTooFar');
    expect(await revertName(c.write(owner, acct, A, 'setSlippage', [1001]))).toBe('SlippageTooHigh');
    await price(150, true); expect(await revertName(payS(acct, await signStock(acct, key)))).toBe('StockSoldShort');
    await price(150); await c.test.increaseTime({ seconds: 4 * 86400 + 60 }); await c.test.mine({ blocks: 1 });
    expect(await revertName(payS(acct, await signStock(acct, key)))).toBe('StalePrice');
    await c.write(d.admin, d.feed, TestFeed.abi, 'set', [0n, await now()]); expect(await revertName(payS(acct, await signStock(acct, key)))).toBe('StalePrice');
  });

  it('takes only what the agent signed, only for listed stocks, and only pays the real pool', async () => {
    const { acct, key } = await holder(), s = await signStock(acct, key, { maxIn: 21_000_000n });
    expect(await revertName(payS(acct, { ...s, maxIn: 30_000_000n }))).toBe('BadSignature');
    expect(await revertName(pay(acct, { m: s.m, signature: s.signature } as any))).toBe('BadSignature');
    const other = await c.deploy(d.admin, TestStock.abi, TestStock.bytecode); await c.write(d.admin, other, TestStock.abi, 'mint', [acct, UNIT]); await c.write(owner, acct, A, 'setStockBudget', [1n, other, UNIT]);
    expect(await revertName(payS(acct, await signStock(acct, key, { stock: other })))).toBe('NotListed');
    expect(await revertName(c.write(stranger, d.stocks, RovixStocksAbi, 'uniswapV3SwapCallback', [1n, 0n, '0x']))).toBe('NotThePool');
    expect(await revertName(c.write(stranger, d.stocks, RovixStocksAbi, 'buyUsdc', [d.stock, usd(1), UNIT, 300n]))).toContain("0xfb8f41b2");
    expect(await revertName(c.deploy(d.admin, RovixStocksAbi, RovixStocksBytecode, [d.usdc, [{ token: other, pool: d.pool, feed: d.feed }]]))).toContain('0xce6b4a56');
  });
});

describe('charging for AI models', () => {
  const charge = (acct: Address, amount: bigint, o: any = {}) => c.write(o.from ?? d.operator, d.settlement, S, 'chargeModels', [[{ account: acct, agentId: o.agentId ?? 1n, amount, nonce: o.nonce ?? ++n }]]);
  const outcome = async (p: Promise<any>) => { const e = events(await p, S, A).find((x) => x.eventName === 'PaymentFailed' || x.eventName === 'ModelsCharged'); return e.eventName === 'ModelsCharged' ? 'charged' : decodeErrorResult({ abi: A as any, data: e.args.reason }).errorName; };

  it('only goes to Rovix revenue, only if the owner allows it, inside the same limits', async () => {
    const { acct } = await setup(limits(5, 8, 300), usd(100));
    expect(await outcome(charge(acct, usd(1)))).toBe('ModelsNotAllowed');
    await c.write(owner, acct, A, 'setLimits', [1n, { ...limits(5, 8, 300, true), modelsDaily: usd(50) }]);
    expect(await outcome(charge(acct, usd(4), { nonce: 77n }))).toBe('charged'); expect(await bal(d.revenue)).toBe(usd(4)); expect((await agentOf(acct, 1n) as any).allocation).toBe(usd(96));
    expect(await outcome(charge(acct, usd(1), { nonce: 77n }))).toBe('NonceAlreadyUsed');
    expect(await outcome(charge(acct, usd(5.01)))).toBe('OverPerPaymentLimit'); expect(await outcome(charge(acct, usd(4.5)))).toBe('OverDailyLimit');
    await c.write(owner, acct, A, 'setAllocation', [1n, usd(1)]); expect(await outcome(charge(acct, usd(2)))).toBe('OverAllocation');
    await c.write(owner, acct, A, 'suspendAgent', [1n]); expect(await outcome(charge(acct, usd(0.5)))).toBe('AgentNotActive');
  });

  it('keeps to a daily limit of its own, whatever else the agent may spend', async () => {
    // The next day has to be in the same 30 days, whatever today is.
    if (((await c.pub.getBlock()).timestamp / 86_400n) % 30n === 29n) { await c.test.increaseTime({ seconds: 86_400 }); await c.test.mine({ blocks: 1 }); }
    const { acct } = await setup({ ...limits(50, 100, 300), modelsDaily: usd(3) }, usd(200)); expect(await outcome(charge(acct, usd(2)))).toBe('charged'); expect(await outcome(charge(acct, usd(1.01)))).toBe('OverModelsLimit'); expect(await outcome(charge(acct, usd(1)))).toBe('charged'); expect(await outcome(charge(acct, 1n))).toBe('OverModelsLimit');
    await c.test.increaseTime({ seconds: 86_400 }); await c.test.mine({ blocks: 1 }); expect(await outcome(charge(acct, usd(3)))).toBe('charged'); expect(await agentOf(acct, 1n)).toMatchObject({ modelsToday: usd(3), spentToday: usd(3), spentThisMonth: usd(6) });
  });

  it('a new operator waits two days in the open, and removing one works at once', async () => {
    const { acct } = await setup(limits(50, 100, 300, false, true), usd(200)), who = user(12), admin = (fn: string, args: unknown[], by: any = d.admin) => c.write(by, d.protocol, P, fn, args);
    for (const by of [stranger, d.operator]) expect(await revertName(admin('announceOperator', [who.address], by))).toBe('OwnableUnauthorizedAccount'); expect(await revertName(admin('startOperator', [who.address]))).toBe('NotReady');
    await admin('announceOperator', [who.address]); expect(await revertName(admin('startOperator', [who.address]))).toBe('NotReady'); expect(await revertName(charge(acct, usd(1), { from: who }))).toBe('NotOperator');
    await c.test.increaseTime({ seconds: 2 * 86_400 - 30 }); await c.test.mine({ blocks: 1 }); expect(await revertName(admin('startOperator', [who.address]))).toBe('NotReady'); await c.test.increaseTime({ seconds: 60 }); await c.test.mine({ blocks: 1 }); await admin('startOperator', [who.address]); expect(await outcome(charge(acct, usd(1), { from: who }))).toBe('charged'); expect(await revertName(admin('startOperator', [who.address]))).toBe('NotReady');
    await admin('removeOperator', [who.address]); expect(await revertName(charge(acct, usd(1), { from: who }))).toBe('NotOperator'); await admin('announceOperator', [who.address]); await admin('removeOperator', [who.address]); await c.test.increaseTime({ seconds: 3 * 86_400 }); await c.test.mine({ blocks: 1 }); expect(await revertName(admin('startOperator', [who.address]))).toBe('NotReady');
    await admin('announceOperator', [who.address]); await c.test.increaseTime({ seconds: 17 * 86_400 }); await c.test.mine({ blocks: 1 }); expect(await revertName(admin('startOperator', [who.address]))).toBe('NotReady'); // Announced long ago is not announced.
  });

  it('cannot be called by anyone but the operator through the settlement contract', async () => {
    const { acct, key } = await setup(limits(5, 8, 300, false, true), usd(100));
    for (const who of [stranger, d.admin, owner]) expect(await revertName(charge(acct, usd(1), { from: who }))).toBe('NotOperator');
    for (const who of [stranger, d.admin, d.operator, owner]) expect(await revertName(c.write(who, acct, A, 'chargeModels', [1n, usd(1), 5n]))).toBe('NotSettlement');
    void key;
  });
});

it('always adds up: 250 random actions, checked after each one', async () => {
  const acct = await openAccount(c, d, owner, usd(1000));
  const keys = [0, 1, 2].map(() => privateKeyToAccount(generatePrivateKey()));
  for (const k of keys) await c.write(owner, acct, A, 'createAgent', [k.address, limits(40, 120, 400), usd(150), []]);
  let seed = 20261221; const rnd = (m: number) => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed % m; };
  const issued = await c.read<bigint>(d.usdc, TestUSDC.abi, 'totalSupply');
  let ok = 0;
  for (let i = 0; i < 250; i++) {
    const id = BigInt(rnd(3) + 1), key = keys[Number(id) - 1], x = usd(rnd(6000) / 100);
    const act = [
      () => sign(acct, key, { agentId: id, amount: x + 1n }).then((s) => pay(acct, s)), () => sign(acct, key, { agentId: id, amount: x + 1n }).then((s) => pay(acct, s)),
      () => c.write(owner, acct, A, 'setAllocation', [id, x * 3n]), () => c.write(owner, acct, A, 'withdraw', [owner.address, x]), () => c.write(owner, acct, A, 'buyCredits', [x]),
      () => c.write(owner, acct, A, 'redeemCredits', [x]), () => c.write(owner, acct, A, 'allocateCredits', [id, x]), () => c.write(owner, acct, A, 'moveAllocation', [id, BigInt(rnd(3) + 1), x]),
      () => c.test.increaseTime({ seconds: rnd(90000) }).then(() => c.test.mine({ blocks: 1 })),
    ][rnd(9)];
    try { await act(); ok++; } catch {}
    const [held, total, ...agents] = await Promise.all([bal(acct), c.read<bigint>(acct, A, 'totalAllocated'), ...[1n, 2n, 3n].map((j) => agentOf(acct, j))]);
    expect(agents.reduce((s: bigint, a: any) => s + a.allocation, 0n)).toBe(total);
    expect(held >= total).toBe(true);
    for (const a of agents as any[]) { expect(a.spentToday <= a.daily && a.spentThisMonth <= a.monthly).toBe(true); }
    const [rh, ro] = await c.read<[bigint, bigint]>(d.reserve, R, 'backing'); expect(rh).toBe(ro);
  }
  expect(ok).toBeGreaterThan(100);
  const parts = await Promise.all([acct, d.pool, d.reserve, d.revenue, payee, owner.address].map(bal));
  expect(parts.reduce((a, b) => a + b, 0n)).toBe(issued);
}, 180_000);
