import { createHash } from 'node:crypto';
const S = 'https://www.rovix.sbs', j = async (p: string, i?: RequestInit) => { const r = await fetch(S + p, i); return { s: r.status, h: r.headers, b: await r.text() }; };
const h = JSON.parse((await j('/api/v1/health')).b); console.log('OUT health', h.ok, h.problems, h.connection);
const m = await j('/mcp', { method: 'POST', body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize' }) }); console.log('OUT mcp', m.s, m.h.get('www-authenticate'));
console.log('OUT resource', (await j('/.well-known/oauth-protected-resource/mcp')).b); console.log('OUT server', (await j('/.well-known/oauth-authorization-server')).b.slice(0, 260));
const r = await j('/oauth/register', { method: 'POST', body: JSON.stringify({ client_name: 'Live check', redirect_uris: ['https://claude.ai/api/mcp/auth_callback'] }) }); console.log('OUT register', r.s, r.b.slice(0, 120));
for (const [a, p, b] of [['POST', '/api/v1/hosted-keys', '{}'], ['PATCH', '/api/v1/connections/x', '{"agentId":null}'], ['POST', '/api/v1/agents/x/change', '{}'], ['POST', '/api/v1/allow', '{}']]) console.log('OUT', p, (await j(p, { method: a, body: b })).s);
for (const p of ['/docs/mcp', '/docs/security', '/docs/getting-started', '/legal/privacy', '/product']) { const x = await j(p); console.log('OUT', p, x.s, /Look and pay|id="hosted"|Nothing to install|store it encrypted/.test(x.b)); }
