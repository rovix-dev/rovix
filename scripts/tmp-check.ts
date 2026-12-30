import { createHash } from 'node:crypto';
for (const p of ['sdk', 'mcp']) { const r = await fetch(`https://www.rovix.sbs/sdk/rovix-${p}-0.3.1.tgz`), b = Buffer.from(await r.arrayBuffer()); console.log('GOT', p, r.status, b.length, createHash('sha256').update(b).digest('hex')); const t = b.toString('base64'); for (let i = 0; i < t.length; i += 4000) console.log(`B64${p}`, t.slice(i, i + 4000)); }
