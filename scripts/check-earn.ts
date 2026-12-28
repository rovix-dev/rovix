// Rehearses RovixEarn on the real Base network without sending anything: lends $1,000 through
// the real Morpho vault, lets 30 days pass, charges for AI and takes everything out.
//   npx tsx scripts/check-earn.ts [rpc url]
import { decodeErrorResult, encodeFunctionData, numberToHex, parseAbi, toHex, type Address, type Hex } from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { RovixEarnAbi as E } from '../contracts/abi';
import { EARN, NETWORKS, RELEASE, STOCKS } from '../src/lib/network';
import { FACTORY, earnRelease, release } from '../src/server/release';

const USDC = NETWORKS[8453].usdc!, erc20 = parseAbi(['function balanceOf(address) view returns (uint256)', 'function transfer(address,uint256) returns (bool)', 'function approve(address,uint256) returns (bool)']);
const URLS = process.argv[2] ? [process.argv[2]] : ['https://mainnet.base.org', 'https://base-rpc.publicnode.com', 'https://base.drpc.org'], owner = privateKeyToAccount(generatePrivateKey()).address, r = earnRelease(RELEASE.current, EARN.vault), usd = (n: number) => BigInt(Math.round(n * 1e6));
type Call = { name: string; from: Address; to: Address; data: Hex; gas?: Hex; fails?: string };
const act = (name: string, from: Address, to: Address, abi: any, functionName: string, args: unknown[], fails?: string): Call => ({ name, from, to, data: encodeFunctionData({ abi, functionName, args }), gas: numberToHex(1_500_000), fails });
const charge = (name: string, n: number, id: number, fails?: string) => act(name, RELEASE.operator, r.address, E, 'charge', [[{ owner, amount: usd(n), ref: toHex(id, { size: 32 }) }]], fails);
const now: Call[] = [{ name: 'deploy', from: RELEASE.operator, to: FACTORY, data: r.data, gas: numberToHex(2_500_000) }, act('fund', STOCKS[0].pool, USDC, erc20, 'transfer', [owner, usd(1000)]), act('approve', owner, USDC, erc20, 'approve', [r.address, usd(1000)]), act('deposit', owner, r.address, E, 'deposit', [usd(1000)]), charge('charge before anything is earned', 0.01, 1, 'NotEarned')];
const later: Call[] = [act('earned', owner, r.address, E, 'earned', [owner]), charge('charge $1', 1, 2), charge('charge $900', 900, 3, 'NotEarned'), act('take out $400', owner, r.address, E, 'withdraw', [usd(400), owner]), act('take out the rest', owner, r.address, E, 'withdrawAll', [owner]), act('owner has', owner, USDC, erc20, 'balanceOf', [owner]), act('left inside', owner, USDC, erc20, 'balanceOf', [r.address])];

const state = Object.fromEntries([owner, RELEASE.operator, STOCKS[0].pool].map((a) => [a, { balance: toHex(10n ** 18n) }])), bare = (c: Call[]) => c.map(({ name: _, fails: __, ...x }) => x);
let out: any[] | undefined;
for (const url of URLS) try {
  const ask = async (method: string, params: unknown[]) => { const j: any = await (await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) })).json(); if (!j.result) throw new Error(JSON.stringify(j.error).slice(0, 300)); return j.result; };
  if ((await ask('eth_getCode', [r.address, 'latest'])) !== '0x' && now[0].name === 'deploy') now.shift(); // Already live, so the real one is used.
  else if (now[0].name === 'deploy' && (await ask('eth_getCode', [RELEASE.current, 'latest'])) === '0x') now.unshift({ name: 'the protocol first', from: RELEASE.operator, to: FACTORY, data: release(USDC, RELEASE.admin, RELEASE.operator).data, gas: numberToHex(16_000_000) });
  const head = await ask('eth_getBlockByNumber', ['latest', false]), time = Number(head.timestamp);
  out = await ask('eth_simulateV1', [{ blockStateCalls: [{ blockOverrides: { time: numberToHex(time + 2) }, stateOverrides: state, calls: bare(now) }, { blockOverrides: { time: numberToHex(time + 30 * 86_400) }, calls: bare(later) }], validation: false }, 'latest']); console.log('through', new URL(url).host); break;
} catch (e) { console.log('  could not use', url, (e as Error).message); }
if (!out) process.exit(1);
let bad = 0; const why = (d: Hex) => { try { return decodeErrorResult({ abi: E as any, data: d }).errorName; } catch { return d?.slice(0, 74); } };
[now, later].forEach((calls, b) => calls.forEach((c, i) => { const x = out![b].calls[i], ok = c.fails ? x.status !== '0x1' && why(x.error?.data ?? x.returnData) === c.fails : x.status === '0x1'; if (!ok) bad++; const read = ['earned', 'owner has', 'left inside'].includes(c.name) ? ` $${Number(BigInt(x.returnData || '0x0')) / 1e6}` : ''; console.log(ok ? 'ok' : 'XX', c.name + read, x.status === '0x1' ? `gas ${Number(x.gasUsed)}` : why(x.error?.data ?? x.returnData)); }));
const n = (i: number) => BigInt(out![1].calls[i].returnData || '0x0'), earned = n(0), back = n(5);
if (earned < usd(1.5) || earned > usd(15) || back < usd(999) + earned - 5n || n(6) !== 0n) { bad++; console.log('XX the amounts do not add up'); }
if (bad) process.exit(1);
console.log(`Everything works on Base. $1,000 earned $${(Number(earned) / 1e6).toFixed(2)} in 30 days, $1 paid for AI, and $${(Number(back) / 1e6).toFixed(2)} came back.`);
