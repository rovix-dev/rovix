import { createHash, randomBytes } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';
import { getAddress, toHex, verifyMessage, type Address } from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { Rovix } from '@rovix/sdk';
import { RovixSharesAbi as H } from '../contracts/abi';
import { RovixSharesBytecode } from '../contracts/abi/bytecode';
import { startChain, deployProtocol, openAccount, user, usd, type Chain, type Deployment, RovixAccountAbi as A, TestStock, TestUSDC } from './chain';
import { handle } from '@/server/api';
import { mcp, oauth } from '@/server/mcp';
import { closeDb, db } from '@/server/db';
import { resetEnv } from '@/server/env';
import { resetChain } from '@/server/chain';
import { forgetShares } from '@/server/shares';
import { forgetStocks } from '@/server/stocks';

// Private AI, against a stand-in that follows Venice's published rules: docs.venice.ai/guides/integrations/x402-venice-api.
let c: Chain, d: Deployment, hub: Address, account: Address, session = '', web: Server;
const owner = user(2), till = user(13).address, origin = 'http://rovix.test', back = 'https://claude.example/callback';
/** normal; late: the money is not seen at first; no: refused; lost: paid, but the answer breaks and credit shows later; silent: nothing comes of it. */
let mode: 'normal' | 'late' | 'no' | 'lost' | 'silent' | 'dear' = 'normal', tries = 0, settled = 0, asked: any[] = [], toRovix: string[] = [];
const credit = new Map<string, number>(), hidden = new Map<string, number>(), used = new Set<string>();
const usdc = (a: Address) => c.pub.readContract({ address: d.usdc, abi: TestUSDC.abi, functionName: 'balanceOf', args: [a] }) as Promise<bigint>;

async function whoIs(r: Request) {
  const h = r.headers.get('sign-in-with-x'); if (!h) return null; const m = JSON.parse(Buffer.from(h, 'base64').toString());
  if (m.domain !== 'api.venice.ai' || m.uri !== 'https://api.venice.ai' || m.chainId !== 'eip155:8453' || m.type !== 'eip191' || used.has(m.nonce) || Math.abs(Date.now() - Date.parse(m.issuedAt)) > 300_000 || Date.parse(m.expirationTime) < Date.now()) return null;
  const lines = [`${m.domain} wants you to sign in with your Ethereum account:`, m.address, '', m.statement, '', `URI: ${m.uri}`, `Version: ${m.version}`, 'Chain ID: 8453', `Nonce: ${m.nonce}`, `Issued At: ${m.issuedAt}`, `Expiration Time: ${m.expirationTime}`];
  if (!(await verifyMessage({ address: m.address, message: lines.join('\n'), signature: m.signature }))) return null; used.add(m.nonce); return getAddress(m.address);
}
// Venice's own default is a loose one, as it was on 31 December 2026.
const models = [['closed-one', 'anonymized', ['default']], ['loose-unrestricted', 'private', ['default']], ['e2ee-one', 'private', []], ['open-small', 'private', []], ['open-main', 'private', ['default_code']], ['open-off', 'private', [], true]].map(([id, privacy, traits, offline]) => ({ id, type: 'text', model_spec: { name: id, privacy, traits, offline: !!offline, availableContextTokens: 128000, capabilities: { supportsE2EE: String(id).startsWith('e2ee') }, pricing: { input: { usd: 1 }, output: { usd: 4 } } } }));
async function venice(r: Request): Promise<Response> {
  const u = new URL(r.url), path = u.pathname.replace('/api/v1', '');
  if (path === '/models') return Response.json({ data: models });
  if (path === '/x402/top-up') {
    const h = r.headers.get('payment-signature'), need = { x402Version: 2, resource: { url: 'https://api.venice.ai/api/v1/x402/top-up' }, accepts: [{ scheme: 'exact', network: 'solana:x', amount: '5000000', asset: 'E', payTo: 'S' }, { scheme: 'exact', network: 'eip155:31337', amount: mode === 'dear' ? '50000000' : '5000000', asset: d.usdc, payTo: till, maxTimeoutSeconds: 300, extra: { name: 'USDC', version: '2' } }] };
    if (!h) return Response.json(need, { status: 402, headers: { 'payment-required': Buffer.from(JSON.stringify(need)).toString('base64') } });
    tries++; if (mode === 'no' || (mode === 'late' && tries < 3)) return Response.json({ error: 'PAYMENT_VERIFICATION_FAILED', message: 'Payment verification failed', details: 'insufficient_funds: contract call failed' }, { status: 400 }); if (mode === 'silent') throw new Error('gone');
    const { authorization: z, signature } = JSON.parse(Buffer.from(h, 'base64').toString()).payload, t = await c.write(user(12), d.usdc, TestUSDC.abi, 'transferWithAuthorization', [z.from, z.to, BigInt(z.value), BigInt(z.validAfter), BigInt(z.validBefore), z.nonce, signature]); settled++;
    const to = mode === 'lost' ? hidden : credit, who = getAddress(z.from); to.set(who, (to.get(who) ?? 0) + Number(z.value) / 1e6); if (mode === 'lost') return Response.json({ error: 'oops' }, { status: 502 });
    return Response.json({ success: true }, { headers: { 'payment-response': Buffer.from(JSON.stringify({ success: true, transaction: t.transactionHash })).toString('base64') } });
  }
  const who = await whoIs(r); if (!who) return Response.json({ error: 'Authentication failed' }, { status: 401 }); const has = credit.get(who) ?? 0;
  if (path.startsWith('/x402/balance/')) return getAddress(path.split('/').pop()!) !== who ? Response.json({}, { status: 403 }) : Response.json({ success: true, data: { walletAddress: who, balanceUsd: has, canConsume: has >= 0.1, minimumTopUpUsd: 5, suggestedTopUpUsd: 10 } });
  if (path === '/chat/completions') {
    if (has < 0.1) return Response.json({ error: 'Insufficient balance', currentBalanceUsd: has, minimumBalanceUsd: 0.1 }, { status: 402 });
    const b: any = await r.json(); asked.push(b); credit.set(who, has - 0.01); return Response.json({ model: b.model, choices: [{ message: { role: 'assistant', content: `heard: ${b.messages.at(-1).content}` }, finish_reason: 'stop' }], usage: { prompt_tokens: 2000, completion_tokens: 2000 } }, { headers: { 'x-balance-remaining': String(has - 0.01) } });
  }
  return new Response('no', { status: 404 });
}
const net: typeof fetch = async (i, init) => { const r = new Request(i as any, init); if (r.url.startsWith('https://api.venice.ai/')) return venice(r); toRovix.push(`${r.url} ${await r.clone().text()}`); return handle(r); };
const call = async (method: string, path: string, body?: unknown) => { const res = await handle(new Request(`${origin}/api/v1${path}`, { method, body: body === undefined ? undefined : JSON.stringify(body), headers: { cookie: `rovix_session=${session}` } })); return { status: res.status, body: (await res.json()) as any, res }; };
const own = async (fn: string, args: unknown[], at: Address = account, abi: any = A) => { const r = await c.write(owner, at, abi, fn, args); await call('POST', '/account/sync', { txHash: r.transactionHash }); };
const limits = (per: number) => ({ perPayment: usd(per), daily: usd(60), monthly: usd(200), approvedPayeesOnly: false, modelsDaily: 0n });
const code = async (p: Promise<any>) => { try { await p; return 'ok'; } catch (e: any) { return e.code ?? e.message; } };
let count = 0n;
/** A new agent with this much USDC, or one that pays from a stock. */
async function agent(money: number, per = 20, shares = 0n) {
  const key = generatePrivateKey(), a = privateKeyToAccount(key).address; await own('createAgent', [a, limits(per), usd(money), []]); const id = ++count;
  if (shares) await own(id && !(await call('GET', '/stocks')).body.opened ? 'openWith' : 'open', [account, id, [d.stock], [shares]], hub, H); return { r: new Rovix({ account, agentId: id, privateKey: key, apiUrl: origin, fetch: net }), a };
}

beforeAll(async () => {
  c = await startChain(); d = await deployProtocol(c); hub = await c.deploy(d.admin, H, RovixSharesBytecode, [d.protocol, [{ token: d.stock, pool: d.pool, feed: d.feed }]]);
  web = createServer((req, res) => { let t = ''; req.on('data', (x) => (t += x)); req.on('end', async () => { try { const r = await venice(new Request(`https://api.venice.ai${req.url}`, { method: req.method, headers: req.headers as any, body: ['GET', 'HEAD'].includes(req.method!) || !t ? undefined : t })); res.writeHead(r.status, Object.fromEntries(r.headers)); res.end(await r.text()); } catch { res.destroy(); } }); });
  const port = await new Promise<number>((ok) => web.listen(0, '127.0.0.1', () => ok((web.address() as any).port)));
  Object.assign(process.env, { NEXT_PUBLIC_ROVIX_CHAIN: '31337', NEXT_PUBLIC_ROVIX_PROTOCOL: d.protocol, ROVIX_LOCAL_SHARES: hub, ROVIX_RPC_URL: c.rpcUrl, ROVIX_OPERATOR_KEY: toHex(d.operator.getHdKey().privateKey!), DATABASE_URL: process.env.TEST_DATABASE_URL ?? 'memory:', ROVIX_TEST_VENICE: `http://127.0.0.1:${port}` });
  resetEnv(); resetChain(); forgetStocks(); forgetShares();
  const s = (await call('POST', '/auth/start', { address: owner.address })).body.message, f = await call('POST', '/auth/finish', { message: s, signature: await owner.signMessage({ message: s }) }); session = /rovix_session=([^;]+)/.exec(f.res.headers.get('set-cookie')!)![1];
  account = await openAccount(c, d, owner, usd(500)); await call('POST', '/account/sync', {});
});
beforeEach(() => { mode = 'normal'; tries = 0; settled = 0; asked = []; toRovix = []; });
afterAll(async () => { web?.close(); await closeDb(); c?.stop(); delete process.env.ROVIX_TEST_VENICE; delete process.env.ROVIX_LOCAL_SHARES; });

it('sells a stock for credit, then asks, and Rovix never sees the question', async () => {
  const { vault } = (await call('GET', '/stocks')).body; await c.write(d.admin, d.stock, TestStock.abi, 'mint', [vault, 2n * 10n ** 8n]);
  const { r, a } = await agent(0, 20, 10n ** 8n), secret = 'is my cat plotting against me';
  expect(await r.privateCredit()).toEqual({ balance: 0, ready: false, minimum: 5 }); expect(await code(r.askPrivate(secret))).toBe('credit_needed'); expect(settled).toBe(0); // Asking never buys by itself.
  const was = await usdc(till), b = await r.buyPrivateCredit({ stocks: ['NVDAc'] }); expect(b).toMatchObject({ balance: 5, ready: true, paid: { amount: '5000000', payee: getAddress(till), left: '0', topUp: { amount: '5000000', stock: { symbol: 'NVDAc' } } } }); expect(b.paid!.receiptId).toMatch(/^rct_/); expect((await usdc(till)) - was).toBe(usd(5)); expect(await usdc(a)).toBe(0n);
  const x = await r.askPrivate(secret); expect(x).toEqual({ text: `heard: ${secret}`, model: 'open-main', cost: 0.01, left: 4.99, cut: false }); expect(asked[0].venice_parameters.enable_web_search).toBe('off'); expect(toRovix.join('\n')).not.toContain('cat');
  expect((await call('GET', '/payments')).body.payments.find((p: any) => p.rail === 'own')).toMatchObject({ payeeName: 'api.venice.ai', amount: '5000000', receiptId: b.paid!.receiptId });
});

it('sends nothing to a model that is not private', async () => {
  const { r } = await agent(6); expect((await r.privateModels()).map((m) => m.id)).toEqual(['loose-unrestricted', 'open-small', 'open-main']); await r.buyPrivateCredit();
  for (const model of ['closed-one', 'open-off', 'e2ee-one', 'made-up']) expect(await code(r.askPrivate('hello', { model }))).toBe('not_private'); expect(asked).toEqual([]); expect((await r.askPrivate('hello', { model: 'open-small' })).model).toBe('open-small');
});

it('buys once: when asked twice, when there is credit, and more only when told', async () => {
  const { r } = await agent(12), both = await Promise.all([r.buyPrivateCredit(), r.buyPrivateCredit()]); expect(both[0].balance).toBe(5); expect(settled).toBe(1);
  expect((await r.buyPrivateCredit()).paid).toBe(null); expect(settled).toBe(1); expect((await r.buyPrivateCredit({ more: true })).balance).toBe(10); expect(settled).toBe(2);
});

it('keeps to the owner’s limits and to a price that makes sense', async () => {
  const small = await agent(20, 2); expect(await code(small.r.buyPrivateCredit())).toBe('over_payment_limit'); const poor = await agent(1); expect(await code(poor.r.buyPrivateCredit())).toBe('insufficient_funds');
  mode = 'dear'; const { r, a } = await agent(60, 60); expect(await code(r.buyPrivateCredit())).toBe('over_max_total'); expect(tries).toBe(0); expect(await usdc(a)).toBe(0n);
});

it('sends the same payment again when Venice has not seen the money yet', async () => { mode = 'late'; const { r } = await agent(6); expect((await r.buyPrivateCredit()).balance).toBe(5); expect(tries).toBe(3); expect(settled).toBe(1); }, 30_000);

it('does not pay again after an answer that got lost, and finds the credit later', async () => {
  mode = 'lost'; const { r, a } = await agent(12); expect(await code(r.buyPrivateCredit())).toBe('credit_unsure'); mode = 'normal'; expect(await code(r.buyPrivateCredit())).toBe('credit_unsure'); expect(settled).toBe(1);
  credit.set(getAddress(a), hidden.get(getAddress(a))!); expect(await r.buyPrivateCredit()).toMatchObject({ balance: 5, paid: null }); expect((await r.askPrivate('hi')).text).toBe('heard: hi'); expect(settled).toBe(1);
}, 30_000);

it('leaves the money in the agent’s wallet when Venice refuses, and it can go back', async () => {
  mode = 'no'; const { r, a } = await agent(6), e: any = await r.buyPrivateCredit().catch((x) => x); expect(e.code).toBe('credit_refused'); expect(e.message).toContain('insufficient_funds'); expect(await usdc(a)).toBe(usd(5)); expect((await r.returnChange()).returned).toBe('5000000'); expect(await usdc(a)).toBe(0n);
}, 40_000);

it('works by link, and holds the door after an unclear purchase even on another machine', async () => {
  const address = (await call('POST', '/hosted-keys', {})).body.address; await own('createAgent', [address, limits(20), usd(20), []]); count++; const id = (await call('GET', '/agents')).body.agents.find((g: any) => g.hosted).id;
  const app: any = await (await oauth(new Request(`${origin}/oauth/register`, { method: 'POST', body: JSON.stringify({ client_name: 'Claude', redirect_uris: [back] }) }))).json(), verifier = randomBytes(32).toString('base64url');
  const g = await call('POST', '/allow', { client_id: app.client_id, redirect_uri: back, response_type: 'code', code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256', agentId: id });
  const { access_token }: any = await (await oauth(new Request(`${origin}/oauth/token`, { method: 'POST', body: new URLSearchParams({ grant_type: 'authorization_code', client_id: app.client_id, redirect_uri: back, code: new URL(g.body.to).searchParams.get('code')!, code_verifier: verifier }) }))).json();
  const tool = async (name: string, args: object = {}) => { const b: any = await (await mcp(new Request(`${origin}/mcp`, { method: 'POST', headers: { authorization: `Bearer ${access_token}` }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }) }))).json(); return { text: b.result?.content?.[0]?.text as string, bad: !!b.result?.isError }; };
  expect((await tool('rovix_private_credit')).text).toBe('Venice credit: $0.00. Not enough to ask anything yet. The least it sells is $5.00.'); expect(await tool('rovix_private_ask', { question: 'hi' })).toMatchObject({ bad: true, text: expect.stringContaining('rovix_private_credit buys $5') });
  mode = 'silent'; expect((await tool('rovix_private_credit', { buy: true })).text).toContain('do not buy more before then'); mode = 'normal'; expect((await tool('rovix_private_credit', { buy: true })).text).toContain('wait ten minutes'); expect(settled).toBe(0);
  await (await db()).query("update leases set until = now() - interval '1 second' where name like 'venice:%'"); const two = await Promise.all([tool('rovix_private_credit', { buy: true }), tool('rovix_private_credit', { buy: true })]); expect(two.filter((x) => x.text.startsWith('Credit bought.'))).toHaveLength(1); expect(settled).toBe(1); expect(two.find((x) => !x.bad)!.text).toMatch(/^Credit bought\. Venice credit: \$5\.00\.\s+Paid \$5\.00 to api\.venice\.ai\. Receipt rct_/);
  const q = 'a very private hosted question', x = await tool('rovix_private_ask', { question: q }); expect(x.text).toBe(`heard: ${q}\n\nopen-main at Venice, about $0.01. Credit left: $4.99.`);
  // Nothing that was asked is anywhere in the database.
  const tables = await (await db()).query("select tablename from pg_tables where schemaname = 'public'"); for (const { tablename } of tables) expect(JSON.stringify(await (await db()).query(`select t::text as row from "${tablename}" t`)), tablename).not.toContain('private hosted question');
}, 60_000);
