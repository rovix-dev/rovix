import { openWeb } from '../src/server/web';
const q = await openWeb('https://quadracomputer.xyz/api/skills/verdict?token_address=0x3F0cFcc1A9BC963279F9EdF23EBDfe9aE024cCCC'); console.log('OUT quadra', q.status, !!q.headers.get('payment-required'), (await q.text()).length);
const g = await openWeb('https://www.rovix.sbs/api/v1/services'); console.log('OUT rovix', g.status, (await g.text()).slice(0, 60));
const r = await openWeb('https://rovix.sbs/'); console.log('OUT redirect', r.status, (await r.text()).includes('Pay with'));
for (const u of ['https://localtest.me/', 'https://127.0.0.1.nip.io/', 'https://169.254.169.254.nip.io/latest/meta-data', 'https://10.0.0.1.nip.io/', 'https://metadata.google.internal/', 'https://no-such-name.example/']) console.log('OUT', u, await openWeb(u).then((x) => `OPENED ${x.status}`, (e) => `${e.code}: ${e.message}`));
