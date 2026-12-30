import { createHash, randomBytes } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { toHex, type Address } from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { startChain, deployProtocol, openAccount, user, usd, type Chain, type Deployment, RovixAccountAbi as A } from './chain';
import { TestUSDC } from '../contracts/abi/test';
import { handle } from '@/server/api';
import { mcp, oauth } from '@/server/mcp';
import { closeDb, db } from '@/server/db';
import { resetEnv } from '@/server/env';
import { resetChain } from '@/server/chain';
import { isPublic, openWeb } from '@/server/web';

// Agents that run in Claude and ChatGPT by link: Rovix keeps their key, and it can do no more than any agent's.
let c: Chain, d: Deployment, account: Address, shop: Server, hits: { url: string; paid: boolean; headers: any }[] = [];
const owner = user(2), stranger = user(3), origin = 'http://rovix.test', back = 'https://claude.example/callback', seller = user(11).address, sessions: Record<string, string> = {};
const call = async (method: string, path: string, body?: unknown, who = 'owner') => { const res = await handle(new Request(`${origin}/api/v1${path}`, { method, body: body === undefined ? undefined : JSON.stringify(body), headers: { cookie: `rovix_session=${sessions[who]}` } })); const b: any = await res.json(); return { status: res.status, body: b, res }; };
const own = async (fn: string, args: unknown[]) => { const r = await c.write(owner, account, A, fn, args); expect((await call('POST', '/account/sync', { txHash: r.transactionHash })).status).toBe(200); };
const tool = async (token: string, name: string, args: object = {}) => { const r = await mcp(new Request(`${origin}/mcp`, { method: 'POST', headers: { authorization: `Bearer ${token}` }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }) })), b: any = await r.json(); return { text: b.result?.content?.[0]?.text as string, bad: !!b.result?.isError, status: r.status, error: b.error }; };
const cash = (a: Address) => c.pub.readContract({ address: d.usdc, abi: TestUSDC.abi, functionName: 'balanceOf', args: [a] }) as Promise<bigint>;
const limits = (per: number, day = 20) => ({ perPayment: usd(per), daily: usd(day), monthly: usd(200), approvedPayeesOnly: false, modelsDaily: 0n });
async function signIn(u: typeof owner, name: string) { const s = (await call('POST', '/auth/start', { address: u.address })).body.message, f = await call('POST', '/auth/finish', { message: s, signature: await u.signMessage({ message: s }) }); sessions[name] = /rovix_session=([^;]+)/.exec(f.res.headers.get('set-cookie')!)![1]; }
async function connect(agentId: string | null, who = 'owner') {
  const app: any = await (await oauth(new Request(`${origin}/oauth/register`, { method: 'POST', body: JSON.stringify({ client_name: 'Claude', redirect_uris: [back] }) }))).json(), verifier = randomBytes(32).toString('base64url');
  const r = await call('POST', '/allow', { client_id: app.client_id, redirect_uri: back, response_type: 'code', code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256', agentId }, who); if (r.status !== 200) return { status: r.status, code: r.body.error.code, token: '' };
  const t: any = await (await oauth(new Request(`${origin}/oauth/token`, { method: 'POST', body: new URLSearchParams({ grant_type: 'authorization_code', client_id: app.client_id, redirect_uri: back, code: new URL(r.body.to).searchParams.get('code')!, code_verifier: verifier }) }))).json(); return { status: 200, code: '', token: t.access_token as string };
}
let address: Address, id = '', token = '';

beforeAll(async () => {
  c = await startChain(); d = await deployProtocol(c);
  Object.assign(process.env, { NEXT_PUBLIC_ROVIX_CHAIN: '31337', NEXT_PUBLIC_ROVIX_PROTOCOL: d.protocol, ROVIX_RPC_URL: c.rpcUrl, ROVIX_OPERATOR_KEY: toHex(d.operator.getHdKey().privateKey!), DATABASE_URL: process.env.TEST_DATABASE_URL ?? 'memory:' });
  resetEnv(); resetChain(); await signIn(owner, 'owner'); await signIn(stranger, 'stranger'); account = await openAccount(c, d, owner, usd(100)); await call('POST', '/account/sync', {}); await openAccount(c, d, stranger, usd(5));
  shop = createServer(async (req, res) => {
    const h = req.headers['payment-signature'] as string; hits.push({ url: req.url!, paid: !!h, headers: req.headers });
    if (req.url === '/away') { res.writeHead(302, { location: '/free' }); return void res.end(); } if (req.url === '/free') return void res.end('free words'); if (req.url === '/big') return void res.end('x'.repeat(1_500_000));
    if (!h) { res.writeHead(402, { 'payment-required': Buffer.from(JSON.stringify({ x402Version: 2, resource: { url: 'http://127.0.0.1:3297/data' }, accepts: [{ scheme: 'exact', network: 'eip155:31337', amount: '10000', asset: d.usdc, payTo: seller, maxTimeoutSeconds: 60, extra: { name: 'USDC', version: '2' } }] })).toString('base64') }); return void res.end('{}'); }
    const { authorization: z, signature } = JSON.parse(Buffer.from(h, 'base64').toString()).payload, t = await c.write(user(12), d.usdc, TestUSDC.abi, 'transferWithAuthorization', [z.from, z.to, BigInt(z.value), BigInt(z.validAfter), BigInt(z.validBefore), z.nonce, signature]);
    res.writeHead(200, { 'payment-response': Buffer.from(JSON.stringify({ success: true, transaction: t.transactionHash })).toString('base64') }); res.end('{"answer":42}');
  }); await new Promise<void>((ok) => shop.listen(3297, '127.0.0.1', ok));
});
afterAll(async () => { shop?.close(); await closeDb(); c?.stop(); delete process.env.ROVIX_AGENT_KEYS_SECRET; });

describe('an agent whose key Rovix keeps', () => {
  it('gets an address, and its key is only ever stored encrypted', async () => {
    const a = await call('POST', '/hosted-keys', {}); expect(a.body).toEqual({ address: expect.stringMatching(/^0x/) }); address = a.body.address; expect((await call('POST', '/hosted-keys', {})).body.address).toBe(address); // Asked twice, given once.
    expect((await call('POST', '/hosted-keys', {}, 'nobody')).status).toBe(401);
    const [row] = await (await db()).query('select * from hosted_keys'); expect(Buffer.from(row.sealed, 'base64')).toHaveLength(60); expect(Object.keys(row).sort()).toEqual(['address', 'created_at', 'developer_id', 'sealed', 'sealed_by']);
    await own('createAgent', [address, limits(5), usd(50), []]); const g = (await call('GET', '/agents')).body.agents[0]; id = g.id; expect(g.hosted).toBe(true); await call('PATCH', `/agents/${id}`, { name: 'Claude' });
    expect((await call('POST', '/hosted-keys', {})).body.address).not.toBe(address);
  });

  it('can only be given to an app by its own owner', async () => {
    expect(await connect(id, 'stranger')).toMatchObject({ status: 404, code: 'no_agent' }); expect(await connect('agt_nothing')).toMatchObject({ code: 'no_agent' });
    await own('createAgent', [privateKeyToAccount(generatePrivateKey()).address, limits(5), usd(5), []]); const other = (await call('GET', '/agents')).body.agents[1]; expect(other.hosted).toBe(false); expect(await connect(other.id)).toMatchObject({ status: 409, code: 'key_elsewhere' });
    token = (await connect(id)).token; expect((await call('GET', '/connections')).body.connections[0]).toMatchObject({ name: 'Claude', agentId: id, agentName: 'Claude' });
  });

  it('pays an address and a paid service, inside its limits, with receipts', async () => {
    expect((await tool(token, 'wallet_dashboard')).text).toContain('This app pays as Claude.'); expect((await tool(token, 'rovix_budget')).text).toContain('Ready to spend: $50.00.');
    const to = user(9).address, p = { payee: to, amount_usd: 2, idempotency_key: 'one' }, r = await tool(token, 'rovix_pay_address', p); expect(r.text).toMatch(/^Paid \$2\.00 plus a \$0\.03 fee\. Payment pay_\w+, receipt rct_/); expect((await tool(token, 'rovix_pay_address', p)).bad).toBe(false); expect(await cash(to)).toBe(usd(2)); // Said twice, paid once.
    const f = await tool(token, 'rovix_fetch', { url: 'http://127.0.0.1:3297/data', max_usd: 0.02 }); expect(f.text).toContain('{"answer":42}'); expect(f.text).toMatch(/Paid \$0\.01 to 127\.0\.0\.1:3297\. Receipt rct_\w+\. For this, \$0\.05 was moved/); expect(await cash(seller)).toBe(usd(0.01)); expect(await cash(address)).toBe(usd(0.04));
    const big = await tool(token, 'rovix_pay_address', { ...p, amount_usd: 6, idempotency_key: 'two' }); expect(big.bad).toBe(true); expect(big.text).toContain('The agent may spend up to $5.00 in one payment.');
    expect((await tool(token, 'rovix_fetch', { url: 'http://127.0.0.1:3297/data', max_usd: 0.001 })).bad).toBe(true); expect((await tool(token, 'rovix_pay_address', { payee: 'me', amount_usd: -1 })).bad).toBe(true);
    // Its owner can take the change back without asking the app.
    expect((await call('POST', `/agents/${id}/change`, {})).body).toMatchObject({ returned: usd(0.04).toString(), status: 'settled' }); expect(await cash(address)).toBe(0n); expect((await call('POST', `/agents/${id}/change`, {})).body.error.code).toBe('no_change'); expect((await call('POST', `/agents/${id}/change`, {}, 'stranger')).status).toBe(404);
  });

  it('stops when paused, when the app is told to only look, and when it is disconnected', async () => {
    const pay = (key: string) => tool(token, 'rovix_pay_address', { payee: user(9).address, amount_usd: 1, idempotency_key: key }), [g] = (await call('GET', '/connections')).body.connections;
    await call('PATCH', `/agents/${id}`, { held: true }); expect((await pay('p1')).text).toContain('agent_suspended'); await call('PATCH', `/agents/${id}`, { held: false });
    expect((await call('PATCH', `/connections/${g.id}`, { agentId: null }, 'stranger')).status).toBe(404); expect((await call('PATCH', `/connections/${g.id}`, { agentId: null })).status).toBe(200); expect((await pay('p2')).text).toContain('not pay yet');
    await call('PATCH', `/connections/${g.id}`, { agentId: id }); expect((await pay('p3')).bad).toBe(false); await call('DELETE', `/connections/${g.id}`); expect((await pay('p4')).status).toBe(401); token = (await connect(id)).token;
  });

  it('opens with nothing but the server\u2019s own secret, which can be changed', async () => {
    const q = (await db()).query, budget = () => tool(token, 'rovix_budget'); process.env.ROVIX_AGENT_KEYS_SECRET = randomBytes(32).toString('hex'); resetEnv(); expect((await budget()).bad).toBe(false); // Older keys still open.
    const next = (await call('POST', '/hosted-keys', {})).body.address, marks = await q('select distinct sealed_by from hosted_keys'); expect(next).toMatch(/^0x/); expect(marks.length).toBeGreaterThanOrEqual(1);
    const kept = process.env.ROVIX_OPERATOR_KEY; process.env.ROVIX_OPERATOR_KEY = generatePrivateKey(); resetEnv(); expect((await budget()).text).toContain('can no longer open'); process.env.ROVIX_OPERATOR_KEY = kept; resetEnv();
    // One key put in another's place does not open.
    await q('update hosted_keys a set sealed = b.sealed from hosted_keys b where a.address = $1 and b.address <> a.address', [address.toLowerCase()]); const x = await budget(); expect(x.text ?? x.error.message).not.toContain('Ready to spend'); 
  });

  it('is left alone once its owner gives it a key of its own', async () => {
    await own('changeSigner', [1n, privateKeyToAccount(generatePrivateKey()).address]); expect((await tool(token, 'rovix_budget')).text).toContain('runs with its own key now'); expect((await call('GET', '/agents')).body.agents[0].hosted).toBe(false);
  });
});

describe('the addresses an app may open', () => {
  it('are on the public web and nowhere else', async () => {
    for (const ip of ['127.0.0.1', '10.1.2.3', '169.254.169.254', '172.20.0.1', '192.168.1.1', '100.100.100.200', '0.0.0.0', '224.0.0.1', '255.255.255.255', '::1', '::', '::ffff:10.0.0.1', '::ffff:127.0.0.1', 'fd00::1', 'fe80::1', '64:ff9b::a00:1', '2002:7f00:1::', '2001:db8::1', 'nonsense']) expect(isPublic(ip), ip).toBe(false);
    for (const ip of ['1.1.1.1', '8.8.8.8', '172.32.0.1', '2606:4700::1111']) expect(isPublic(ip), ip).toBe(true);
    for (const url of ['http://example.com/', 'https://127.0.0.1/', 'https://2130706433/', 'https://0x7f.1/', 'https://[::1]/', 'https://[::ffff:169.254.169.254]/', 'https://localhost/', 'https://example.com:8443/', 'https://user:pw@example.com/', 'file:///etc/passwd', 'ftp://example.com/', 'not a url']) await expect(openWeb(url), url).rejects.toMatchObject({ code: 'address_not_allowed' });
  });
  it('are read with care: redirects for plain reads only, and no endless answers', async () => {
    hits = []; expect(await (await openWeb('http://127.0.0.1:3297/away', {}, true)).text()).toBe('free words'); expect((await openWeb('http://127.0.0.1:3297/away', { headers: { 'payment-signature': 'x' } }, true)).status).toBe(302); expect((await openWeb('http://127.0.0.1:3297/away', { method: 'POST', body: '{}' }, true)).status).toBe(302);
    expect((await (await openWeb('http://127.0.0.1:3297/big', {}, true)).text()).length).toBe(1_000_000); expect(hits.every((h) => !h.headers.cookie && !h.headers.authorization)).toBe(true);
  });
});
