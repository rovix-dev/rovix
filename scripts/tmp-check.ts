import { createPublicClient, http, parseAbi, encodeFunctionData, decodeFunctionResult } from 'viem';
import { base } from 'viem/chains';
import { SHARES, SHARE_STOCKS, QUADRA } from '../src/lib/network';
import { RovixSharesAbi } from '../contracts/abi';
const abi = parseAbi(['struct Key { address currency0; address currency1; uint24 fee; int24 tickSpacing; address hooks; }', 'struct Launch { address creator; address creatorRecipient; Key key; }', 'function launches(address token) view returns (Launch)', 'function collect(address token) returns (uint256 amount0, uint256 amount1)']);
const pub = createPublicClient({ chain: base, transport: http('https://mainnet.base.org', { retryCount: 8, retryDelay: 700 }), batch: { multicall: { batchSize: 4096, wait: 20 } } });
const ask = async (p: string) => { const r = await fetch(QUADRA.site + p, { headers: { 'x-quadra': '1' } }); return r.ok ? r.json() : { bad: r.status }; };
const a: any = await ask('/api/launchpad/coins?limit=5'); console.log('OUT keys', JSON.stringify(Object.keys(a)), JSON.stringify(a.coins?.[0] ?? a).slice(0, 900));
let all: any[] = []; for (const q of ['?limit=5000', '?limit=1000', '?sort=volume&limit=500', '']) { const r: any = await ask('/api/launchpad/coins' + q); if (r.coins?.length > all.length) all = r.coins; } console.log('OUT got', all.length);
const px = new Map<string, number>(); for (const s of SHARE_STOCKS) px.set(s.token.toLowerCase(), Number(await pub.readContract({ address: SHARES.address, abi: RovixSharesAbi, functionName: 'priceOf', args: [s.token] } as any).then((x: any) => Array.isArray(x) ? x[0] : x)) / 1e8);
const mc = '0xcA11bde05977b3631167028862bE2a173976CA11' as const, m3 = parseAbi(['struct C { address target; bool allowFailure; bytes callData; }', 'struct R { bool success; bytes returnData; }', 'function aggregate3(C[] calls) payable returns (R[])']);
const byOwner = new Map<string, number>(); let stockCoins = 0, withFees = 0, total = 0; const toks = all.map((c) => c.token).filter((t) => /^0x[0-9a-fA-F]{40}$/.test(t ?? ''));
for (let i = 0; i < toks.length; i += 40) {
  const some = toks.slice(i, i + 40), calls = some.flatMap((t: any) => [{ target: QUADRA.factory, allowFailure: true, callData: encodeFunctionData({ abi, functionName: 'launches', args: [t] }) }, { target: QUADRA.factory, allowFailure: true, callData: encodeFunctionData({ abi, functionName: 'collect', args: [t] }) }]);
  const r: any = await pub.simulateContract({ address: mc, abi: m3, functionName: 'aggregate3', args: [calls as any] }).then((x) => x.result).catch((e) => { console.log('OUT err', String(e.shortMessage).slice(0, 120)); return []; });
  for (let j = 0; j * 2 < r.length; j++) { if (!r[j * 2].success) continue; let l: any; try { l = decodeFunctionResult({ abi, functionName: 'launches', data: r[j * 2].returnData }); } catch { continue; }
    const c = [l.key.currency0.toLowerCase(), l.key.currency1.toLowerCase()], k = c.findIndex((x) => px.has(x)); const isStock = c.some((x) => x.startsWith('0xb2000000')); if (isStock) stockCoins++; if (k < 0 || !r[j * 2 + 1].success) continue;
    const [x, y] = decodeFunctionResult({ abi, functionName: 'collect', data: r[j * 2 + 1].returnData }) as any, usd = Number(k ? y : x) / 1e8 * px.get(c[k])! * .8; if (usd > 0.01) { withFees++; total += usd; const o = l.creatorRecipient.toLowerCase(); byOwner.set(o, (byOwner.get(o) ?? 0) + usd); } }
}
const s = [...byOwner.values()].sort((a, b) => b - a); console.log('OUT stock coins', stockCoins, 'with fees waiting', withFees, 'creators', s.length, 'total $', total.toFixed(2), 'top', s.slice(0, 12).map((x) => x.toFixed(2)).join(' '), 'over $1:', s.filter((x) => x > 1).length, 'over $10:', s.filter((x) => x > 10).length);
