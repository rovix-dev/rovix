// Rehearses real trading on the real Base network without sending anything: opens a desk, then
// buys and sells every market through its real pool and price feed, and takes everything out.
//   npx tsx scripts/check-desk.ts [rpc url]
import { decodeErrorResult, encodeFunctionData, numberToHex, parseAbi, toHex, type Address, type Hex } from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { RovixDeskAbi as D, RovixTradeAbi as T } from '../contracts/abi';
import { NETWORKS, RELEASE, STOCKS } from '../src/lib/network';
import { MARKETS } from '../src/lib/trading';
import { FACTORY, release, tradeRelease } from '../src/server/release';

const USDC = NETWORKS[8453].usdc!, erc20 = parseAbi(['function balanceOf(address) view returns (uint256)', 'function transfer(address,uint256) returns (bool)', 'function approve(address,uint256) returns (bool)']), usd = (n: number) => BigInt(Math.round(n * 1e6));
const URLS = process.argv[2] ? [process.argv[2]] : ['https://mainnet.base.org', 'https://base-rpc.publicnode.com', 'https://base.drpc.org'], owner = privateKeyToAccount(generatePrivateKey()).address, agent = privateKeyToAccount(generatePrivateKey()), r = tradeRelease(RELEASE.current), limits = { perTrade: usd(100), daily: usd(1000), slippageBps: 300, monthlyLossBps: 1000 };
type Call = { from: Address; to: Address; data: Hex; gas: Hex };
const act = (from: Address, to: Address, abi: any, functionName: string, args: unknown[], gas = 2_000_000): Call => ({ from, to, data: encodeFunctionData({ abi, functionName, args }), gas: numberToHex(gas) }), why = (x: any) => { const d = x.error?.data ?? x.returnData; try { return decodeErrorResult({ abi: D as any, data: d }).errorName; } catch { return String(d).slice(0, 74); } };
async function simulate(calls: Call[]) {
  let last: unknown;
  for (const url of URLS) try { const j: any = await (await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_simulateV1', params: [{ blockStateCalls: [{ stateOverrides: Object.fromEntries([owner, RELEASE.operator, STOCKS[0].pool].map((a) => [a, { balance: toHex(10n ** 18n) }])), calls }], validation: false }, 'latest'] }) })).json(); if (!j.result) throw new Error(JSON.stringify(j.error).slice(0, 200)); return j.result[0].calls as any[]; } catch (e) { last = e; console.log('  could not use', url, (e as Error).message); }
  throw last;
}
const setup: Call[] = [{ from: RELEASE.operator, to: FACTORY, data: r.data, gas: numberToHex(9_000_000) }, act(STOCKS[0].pool, USDC, erc20, 'transfer', [owner, usd(500)]), act(owner, USDC, erc20, 'approve', [r.address, usd(500)]), act(owner, r.address, T, 'open', [agent.address, limits, false, usd(500)]), act(owner, r.address, T, 'desksOf', [owner])];
const live = (await simulate([act(owner, r.address, T, 'mostPerDesk', [])]))[0].returnData !== '0x'; if (live) setup.shift();
const protocolLive = (await simulate([act(owner, RELEASE.current, parseAbi(['function version() view returns (uint256)']), 'version', [])]))[0].returnData !== '0x'; if (!protocolLive) setup.unshift({ from: RELEASE.operator, to: FACTORY, data: release(USDC, RELEASE.admin, RELEASE.operator).data, gas: numberToHex(16_000_000) });
const first = await simulate(setup); let bad = 0; first.forEach((x, i) => { if (x.status !== '0x1') { bad++; console.log('XX setup', i, why(x)); } }); if (bad) process.exit(1);
const desk = `0x${first.at(-1)!.returnData.slice(-40)}` as Address; console.log(live ? 'using the live contract' : `deployed, gas ${Number(first[protocolLive ? 0 : 1].gasUsed)}`, '| opened a desk, gas', Number(first.at(-2)!.gasUsed));
const deadline = BigInt(Math.floor(Date.now() / 1000) + 3000), types = { Trade: [{ name: 'market', type: 'address' }, { name: 'buy', type: 'bool' }, { name: 'amount', type: 'uint256' }, { name: 'minOut', type: 'uint256' }, { name: 'nonce', type: 'uint256' }, { name: 'deadline', type: 'uint256' }] } as const;
const trade = async (market: Address, buy: boolean, amount: bigint, nonce: bigint) => { const t = { market, buy, amount, minOut: 0n, nonce, deadline }; return act(RELEASE.operator, desk, D, 'trade', [t, await agent.signTypedData({ domain: { name: 'Rovix Desk', version: '1', chainId: 8453, verifyingContract: desk }, types, primaryType: 'Trade', message: t })]); };
for (const m of MARKETS) {
  await new Promise((ok) => setTimeout(ok, 1200));
  const buy = await trade(m.token, true, usd(50), 1n), one = await simulate([...setup, buy]), b = one.at(-1)!; if (b.status !== '0x1') { bad++; console.log('XX', m.symbol, 'buy:', why(b)); continue; }
  const got = BigInt(b.returnData), out = await simulate([...setup, buy, await trade(m.token, false, got / 2n, 2n), act(owner, desk, D, 'sellAllAndWithdraw', [owner, usd(499)], 3_000_000), act(owner, USDC, erc20, 'balanceOf', [owner]), act(owner, m.token, erc20, 'balanceOf', [desk]), act(owner, USDC, erc20, 'balanceOf', [desk])]), n = out.length, fail = out.findIndex((x) => x.status !== '0x1');
  const back = Number(BigInt(out[n - 3].returnData || '0x0')) / 1e6, fine = fail < 0 && back > 497 && back < 502 && BigInt(out[n - 2].returnData) === 0n && BigInt(out[n - 1].returnData) === 0n; if (!fine) bad++;
  console.log(fine ? 'ok' : 'XX', m.symbol.padEnd(7), fail >= 0 ? `step ${fail - setup.length}: ${why(out[fail])}` : `$50 bought ${(Number(got) / 10 ** m.decimals).toPrecision(6)}, sold it all, $${back.toFixed(2)} of $500 came back. gas ${Number(out[setup.length].gasUsed)} and ${Number(out[setup.length + 1].gasUsed)}`);
}
if (bad) { console.log(`${bad} problem(s)`); process.exit(1); } console.log('Real trading works on Base');
