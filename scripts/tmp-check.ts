process.env.CHECK_SHARES = '2';
// Rehearses paying with stocks on the real Base network without sending anything: opens a vault,
// then pays in every stock and from every stock through its real token, pool and price feed, sells
// the fees, and routes a real Quadra coin's creator fees into the vault and back out.
//   npx tsx scripts/check-shares.ts [rpc url]
// With CHECK_SHARES=2 it does the same on the next version, and draws a line under every stock.
import { decodeErrorResult, encodeFunctionData, getAddress, numberToHex, parseAbi, toHex, zeroHash, type Address, type Hex } from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { RovixAccountAbi as A, RovixProtocolAbi as P, RovixSharesV2Abi as H, RovixVaultV2Abi as K } from '../contracts/abi';
import { NETWORKS, QUADRA, RELEASE, SHARE_STOCKS, SHARES, STOCKS } from '../src/lib/network';
import { FACTORY, sharesRelease } from '../src/server/release';
import { factoryAbi } from '../src/server/quadra';
import { sharePaymentTypedData } from '../packages/sdk/src/protocol';

const USDC = NETWORKS[8453].usdc!, erc20 = parseAbi(['function balanceOf(address) view returns (uint256)', 'function transfer(address,uint256) returns (bool)']), setTo = parseAbi(['function setCreatorRecipient(address token, address recipient)']), usd = (n: number) => BigInt(Math.round(n * 1e6));
const URLS = process.argv[2] ? [process.argv[2]] : ['https://mainnet.base.org', 'https://base-rpc.publicnode.com', 'https://base.drpc.org'], owner = privateKeyToAccount(generatePrivateKey()).address, seller = privateKeyToAccount(generatePrivateKey()).address, agent = privateKeyToAccount(generatePrivateKey()), NEXT = process.env.CHECK_SHARES === '2' || SHARES.version === 2, r = sharesRelease(RELEASE.current, NEXT ? 2 : 1), hub = r.address, protocol = RELEASE.current;
type Call = { from: Address; to: Address; data: Hex; gas: Hex };
const act = (from: Address, to: Address, abi: any, functionName: string, args: unknown[] = [], gas = 2_000_000): Call => ({ from, to, data: encodeFunctionData({ abi, functionName, args }), gas: numberToHex(gas) }), wait = (n: number) => new Promise((ok) => setTimeout(ok, n));
const why = (x: any) => { const d = x.error?.data ?? x.returnData; try { return decodeErrorResult({ abi: K, data: d }).errorName; } catch { return `${x.error?.message ?? ''} ${String(d).slice(0, 140)}`; } };
const rich = Object.fromEntries([owner, RELEASE.operator, RELEASE.admin, agent.address, ...SHARE_STOCKS.map((s) => s.pool)].map((a) => [a, { balance: toHex(10n ** 18n) }]));
async function simulate(calls: Call[], more: Address[] = []) {
  let last: unknown; const over = { ...rich, ...Object.fromEntries(more.map((a) => [a, { balance: toHex(10n ** 18n) }])) };
  for (let i = 0; i < 9; i++) try { const j: any = await (await fetch(URLS[i % URLS.length], { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_simulateV1', params: [{ blockStateCalls: [{ stateOverrides: over, calls }] }, 'latest'] }) })).json(); if (j.result) return j.result[0].calls as any[]; last = new Error(JSON.stringify(j.error).slice(0, 300)); await wait(1200); } catch (e) { last = e; await wait(1200); }
  throw last;
}
let bad = 0; const fail = (what: string, x: any) => { bad++; console.log('XX', what, why(x)); };

const setup: Call[] = [act(owner, protocol, P, 'createAccount')]; const [look, live] = await simulate([act(owner, protocol, P, 'nextAccountAddress', [owner]), act(owner, hub, H, 'stocks')]); const account = `0x${look.returnData.slice(-40)}` as Address, isLive = live.returnData !== '0x';
if (!isLive) setup.unshift({ from: RELEASE.operator, to: FACTORY, data: r.data, gas: numberToHex(14_000_000) });
setup.push(act(owner, account, A, 'createAgent', [agent.address, { perPayment: usd(500), daily: usd(5000), monthly: usd(9000), approvedPayeesOnly: false, modelsDaily: usd(100) }, 0n, []]), act(owner, hub, H, 'openWith', [account, 1n, SHARE_STOCKS.map((s) => s.token), SHARE_STOCKS.map(() => 10n ** 12n)], 4_000_000), act(owner, hub, H, 'vaultOf', [account]));
const first = await simulate(setup); first.forEach((x, i) => { if (x.status !== '0x1') fail(`setup ${i}`, x); }); if (bad) process.exit(1);
const vault = getAddress(`0x${first.at(-1)!.returnData.slice(-40)}`); console.log(isLive ? 'using the live contract' : `deployed at ${hub}, gas ${Number(first[0].gasUsed)}`, '| opened a vault, gas', Number(first.at(-2)!.gasUsed));

const deadline = BigInt(Math.floor(Date.now() / 1000) + 3000);
const pay = async (stock: Address, inStock: boolean, amount: bigint, nonce: bigint) => { const m = { agentId: 1n, payee: seller, amount, maxFee: (amount * 150n) / 10_000n, nonce, deadline, ref: zeroHash, stock, maxIn: 10n ** 12n, inStock }; return act(RELEASE.operator, hub, H, 'settle', [[{ vault, payment: m, fee: m.maxFee, signature: await agent.signTypedData(sharePaymentTypedData(8453, vault, m)) }]], 2_500_000); };
let most = 0;
for (const s of SHARE_STOCKS) {
  await wait(900); const calls = [...setup, act(s.pool, s.token, erc20, 'transfer', [vault, 10n ** 8n]), await pay(s.token, true, usd(0.3), 1n), await pay(s.token, false, usd(20), 2n), act(RELEASE.operator, hub, H, 'chargeModels', [[{ vault, agentId: 1n, stock: s.token, amount: usd(1), nonce: 3n }]], 2_500_000), act(owner, s.token, erc20, 'balanceOf', [seller]), act(owner, USDC, erc20, 'balanceOf', [seller]), act(owner, s.token, erc20, 'balanceOf', [vault]), act(owner, hub, H, 'priceOf', [s.token]), act(owner, vault, K, 'withdraw', [s.token, owner, 1n]), await pay(s.token, false, usd(0.1), 4n), await pay(s.token, false, usd(0.01), 5n)];
  const out = await simulate(calls), t = out.slice(setup.length), n = (i: number) => BigInt(t[i].returnData), topics = (i: number) => (t[i].logs ?? []).at(-1)?.topics?.[0];
  const [, paid, sold, ai] = t; const said = t.findIndex((x) => x.status !== '0x1'); if (said >= 0) { fail(`${s.symbol} step ${said}`, t[said]); continue; }
  if (n(5) !== usd(20) || n(4) === 0n || topics(1) === undefined) { bad++; console.log('XX', s.symbol, 'did not pay', n(4), n(5), JSON.stringify(paid.logs?.at(-1)?.data)?.slice(0, 300), JSON.stringify(sold.logs?.at(-1)?.data)?.slice(0, 300)); continue; }
  // Each pays the seller and the fee in USDC, so a sale that quietly failed would have no transfers.
  const cents = [9, 10].map((i) => (t[i].logs ?? []).length); if (cents.some((x) => x < 4)) { bad++; console.log('XX', s.symbol, 'did not sell cents', cents); continue; }
  const price = Number(n(7)) / 1e8, worth = (Number(n(4)) / 1e8) * price, took = ((10 ** 8 - Number(n(6)) - Number(n(4)) * 1.015) / 1e8) * price; most = Math.max(most, Number(sold.gasUsed));
  console.log('ok', s.symbol.padEnd(7), `$${price.toFixed(2)}`, `| $0.30 in stock is worth $${worth.toFixed(4)}, gas ${Number(paid.gasUsed)}`, `| $21.30 sold for took $${took.toFixed(2)}, gas ${Number(sold.gasUsed)}`, `| AI gas ${Number(ai.gasUsed)} | 10 cents and 1 cent sold, gas ${Number(t[9].gasUsed)} and ${Number(t[10].gasUsed)}`);
}
console.log('most gas for one sale', most);

// House Money with the real prices. The line is $5 under what is there, so $4 goes through and the next $3 does not.
if (NEXT) for (const s of SHARE_STOCKS) {
  await wait(900); const put = act(s.pool, s.token, erc20, 'transfer', [vault, 10n ** 8n]), left = act(owner, vault, K, 'gains', [s.token]), [p] = (await simulate([...setup, put, left])).slice(-1), there = BigInt(`0x${p.returnData.slice(66, 130)}`), keep = there - usd(5), read = (x: any) => [0, 1, 2, 3].map((i) => BigInt(`0x${x.returnData.slice(2 + i * 64, 66 + i * 64)}`));
  const out = (await simulate([...setup, put, act(owner, vault, K, 'setLine', [s.token, keep]), await pay(s.token, false, usd(4), 1n), await pay(s.token, true, usd(3), 2n), left, act(s.pool, s.token, erc20, 'transfer', [vault, 10n ** 7n]), await pay(s.token, true, usd(3), 3n), act(seller, vault, K, 'countAdded', [s.token]), left, act(owner, vault, K, 'withdraw', [s.token, owner, 10n ** 8n / 2n]), left])).slice(setup.length + 1);
  const no = out.findIndex((x) => x.status !== '0x1'); if (no >= 0) { fail(`${s.symbol} line step ${no}`, out[no]); continue; }
  const [g, after, half] = [3, 7, 9].map((i) => read(out[i])), moved = [1, 2, 5].map((i) => (out[i].logs ?? []).length > 1);
  if (g[0] !== keep || g[1] < keep || String(moved) !== 'true,false,false' || after[0] <= keep || after[2] !== 0n || half[0] >= after[0]) { bad++; console.log('XX', s.symbol, 'line', String(moved), g.map(String), after.map(String), half.map(String)); continue; }
  console.log('ok', s.symbol.padEnd(7), `line $${(Number(keep) / 1e6).toFixed(2)}, worth $${(Number(g[1]) / 1e6).toFixed(2)} after $4 was paid and $3 refused`, `| a tenth of a share added, line $${(Number(after[0]) / 1e6).toFixed(2)}`, `| half out, line $${(Number(half[0]) / 1e6).toFixed(2)}`, `| sale gas ${Number(out[1].gasUsed)}, counting gas ${Number(out[6].gasUsed)}`);
}

// A real coin from Quadra: its fees are pointed at the vault, collected there, and pointed back.
const coin = '0xB20000000000000000000065ed91aad9B9c8a833' as Address, [l] = await simulate([act(owner, QUADRA.factory, factoryAbi, 'launches', [coin])]), was = getAddress(`0x${l.returnData.slice(2 + 64 + 24, 2 + 128)}`);
const quadra = await simulate([...setup, act(was, QUADRA.factory, setTo, 'setCreatorRecipient', [coin, vault]), act(owner, QUADRA.factory, factoryAbi, 'collect', [coin], 3_000_000), act(owner, coin, erc20, 'balanceOf', [vault]), act(owner, vault, K, 'act', [QUADRA.factory, 0n, encodeFunctionData({ abi: setTo, functionName: 'setCreatorRecipient', args: [coin, owner] })]), act(owner, QUADRA.factory, factoryAbi, 'launches', [coin])], [was]);
quadra.slice(setup.length).forEach((x, i) => { if (x.status !== '0x1') fail(`Quadra step ${i}`, x); }); const back = getAddress(`0x${quadra.at(-1)!.returnData.slice(2 + 64 + 24, 2 + 128)}`);
if (back !== owner) { bad++; console.log('XX the right to the fees did not come back'); } else console.log('ok Quadra: fees went to the vault, coins received', BigInt(quadra.at(-3)!.returnData).toString(), 'and the right to them came back to the owner');
console.log(bad ? `${bad} problems` : `All ${SHARE_STOCKS.length} stocks work`); void STOCKS; process.exit(bad ? 1 : 0);
