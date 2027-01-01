import { createPublicClient, http } from 'viem'; import { base } from 'viem/chains';
import { RovixSharesV2Abi as H } from '../contracts/abi'; import { SHARES, SHARE_STOCKS, RELEASE } from '../src/lib/network';
const S = 'https://www.rovix.sbs', out = (...a: any[]) => console.log('OUT', ...a), nap = (n: number) => new Promise((ok) => setTimeout(ok, n));
const pub = createPublicClient({ chain: base, transport: http('https://mainnet.base.org', { retryCount: 6, retryDelay: 900 }) });
(async () => {
  let size = 0; for (let i = 0; i < 25 && !size; i++) { await fetch(`${S}/api/v1/record`).catch(() => {}); await nap(20000); size = ((await pub.getCode({ address: SHARES.address })) ?? '0x').length / 2 - 1; out('try', i, 'contract bytes', Math.max(size, 0)); }
  if (size > 0) { const get = (functionName: any, args: any[] = []) => pub.readContract({ address: SHARES.address, abi: H, functionName, args } as any) as Promise<any>, list = await get('stocks'); out('stocks', list.length, 'protocol ok', (await get('protocol')) === RELEASE.current, 'same list', SHARE_STOCKS.every((s) => list.some((x: string) => x.toLowerCase() === s.token.toLowerCase()))); let n = 0; for (const s of SHARE_STOCKS) { await nap(250); if ((await get('priceOf', [s.token])) > 0n) n++; } out('live prices', n); }
  for (const p of ['/', '/app', '/docs/house-money', '/docs/stocks', '/docs/status']) { const r = await fetch(S + p), t = await r.text(); out(p, r.status, /House Money/.test(t)); }
  const h: any = await (await fetch(`${S}/api/v1/health`)).json(); out('health', h.ok, JSON.stringify(h.problems), h.contracts?.shares);
})();
