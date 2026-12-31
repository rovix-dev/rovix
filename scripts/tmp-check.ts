import { createHash } from 'node:crypto';
const S = 'https://www.rovix.sbs', out = (...a: any[]) => console.log('OUT', ...a);
(async () => {
  for (const p of ['/', '/docs/private-ai', '/docs/mcp', '/docs/status', '/legal/privacy', '/legal/terms', '/app']) { const r = await fetch(S + p), t = await r.text(); out(p, r.status, 'venice' , /Venice/.test(t)); }
  const h: any = await (await fetch(`${S}/api/v1/health`)).json(); out('health', JSON.stringify(h).slice(0, 500));
  for (const v of ['0.3.0', '0.3.1', '0.4.0', '0.5.0', '0.6.0']) for (const p of ['sdk', 'mcp']) { const r = await fetch(`${S}/sdk/rovix-${p}-${v}.tgz`), b = Buffer.from(await r.arrayBuffer()); out(p, v, r.status, b.length, createHash('sha256').update(b).digest('hex').slice(0, 12)); }
  out('mcp without sign-in', (await fetch(`${S}/mcp`, { method: 'POST', body: '{}' })).status); out('agents without sign-in', (await fetch(`${S}/api/v1/agents`)).status);
})();
