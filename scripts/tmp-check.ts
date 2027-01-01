const S = 'https://www.rovix.sbs', out = (...a: any[]) => console.log('OUT', ...a);
(async () => {
  for (const p of ['/', '/app', '/docs/stocks', '/docs/status', '/docs/house-money']) { const r = await fetch(S + p), t = await r.text(); out(p, r.status, 'House Money shown:', /House Money/.test(t)); }
  await fetch(`${S}/api/v1/record`); await new Promise((ok) => setTimeout(ok, 30000)); const h: any = await (await fetch(`${S}/api/v1/health`)).json(); out('health', h.ok, JSON.stringify(h.problems ?? []), 'stock contract', h.contracts?.shares);
  const code = async (a: string) => ((await (await fetch('https://mainnet.base.org', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_getCode', params: [a, 'latest'] }) })).json()) as any).result?.length; out('live contract code', await code('0xA99a950878a209283BfA1bc6bD75bbA61b6BfBc2'), 'new contract code', await code('0xBCBeCD7F30458D86c5682a71293F990BbE45F436'));
})();
