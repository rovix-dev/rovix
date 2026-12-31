import { createHash, randomBytes } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { keccak256, parseEventLogs, stringToHex, toHex, type Address } from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { Rovix } from '@rovix/sdk';
import { startChain, deployProtocol, openAccount, user, usd, type Chain, type Deployment, RovixAccountAbi as A } from './chain';
import { TestIdentity, TestReputation } from '../contracts/abi/test';
import { handle } from '@/server/api';
import { mcp, oauth } from '@/server/mcp';
import { sendStatements } from '@/server/payments';
import { closeDb, db } from '@/server/db';
import { resetEnv } from '@/server/env';
import { resetChain } from '@/server/chain';

// The two things that reach outside Rovix: apps such as Claude that can see an account, and
// the public name and daily statements of an agent on Base.
let c: Chain, d: Deployment, account: Address, session = '', id = '', agent: Rovix, identity: Address, reputation: Address;
const owner = user(2), origin = 'http://rovix.test', key = generatePrivateKey(), back = 'https://claude.example/callback';
const call = async (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) => { const res = await handle(new Request(`${origin}/api/v1${path}`, { method, body: body === undefined ? undefined : JSON.stringify(body), headers: { cookie: `rovix_session=${session}`, ...headers } })); const t = await res.text(); let b: any = t; try { b = JSON.parse(t); } catch {} return { status: res.status, body: b, text: t, res }; };
const own = async (fn: string, args: unknown[]) => { const r = await c.write(owner, account, A, fn, args); expect((await call('POST', '/account/sync', { txHash: r.transactionHash })).status).toBe(200); };
const form = async (f: Record<string, string>) => { const r = await oauth(new Request(`${origin}/oauth/token`, { method: 'POST', body: new URLSearchParams(f) })); return { status: r.status, body: await r.json() as any }; };
const rpc = async (token: string, method: string, params: object = {}, rid: number | null = 1) => { const r = await mcp(new Request(`${origin}/mcp`, { method: 'POST', headers: token ? { authorization: `Bearer ${token}` } : {}, body: JSON.stringify({ jsonrpc: '2.0', ...(rid === null ? {} : { id: rid }), method, params }) })); const t = await r.text(); return { status: r.status, head: r.headers, body: t ? JSON.parse(t) : null }; };
const tool = async (token: string, name: string, args: object = {}) => (await rpc(token, 'tools/call', { name, arguments: args })).body.result;
const register = async (uris: unknown, name = 'Claude') => { const r = await oauth(new Request(`${origin}/oauth/register`, { method: 'POST', body: JSON.stringify({ client_name: name, redirect_uris: uris }) })); return { status: r.status, body: await r.json() as any }; };
const pkce = () => { const verifier = randomBytes(32).toString('base64url'); return { verifier, challenge: createHash('sha256').update(verifier).digest('base64url') }; };
const askFor = (client_id: string, challenge: string, more = {}) => ({ client_id, redirect_uri: back, response_type: 'code', code_challenge: challenge, code_challenge_method: 'S256', resource: `${origin}/mcp`, state: 'st&te', ...more });
async function connect() {
  const app = (await register([back])).body.client_id, p = pkce(), to = new URL((await call('POST', '/allow', askFor(app, p.challenge))).body.to);
  return { app, p, code: to.searchParams.get('code')!, to };
}

beforeAll(async () => {
  c = await startChain(); d = await deployProtocol(c);
  identity = await c.deploy(d.admin, TestIdentity.abi, TestIdentity.bytecode); reputation = await c.deploy(d.admin, TestReputation.abi, TestReputation.bytecode, [identity]);
  Object.assign(process.env, { NEXT_PUBLIC_ROVIX_CHAIN: '31337', NEXT_PUBLIC_ROVIX_PROTOCOL: d.protocol, ROVIX_RPC_URL: c.rpcUrl, ROVIX_OPERATOR_KEY: toHex(d.operator.getHdKey().privateKey!), DATABASE_URL: process.env.TEST_DATABASE_URL ?? 'memory:', ROVIX_LOCAL_IDENTITY: identity, ROVIX_LOCAL_REPUTATION: reputation });
  resetEnv(); resetChain();
  const s = (await call('POST', '/auth/start', { address: owner.address })).body.message, f = await call('POST', '/auth/finish', { message: s, signature: await owner.signMessage({ message: s }) }); session = /rovix_session=([^;]+)/.exec(f.res.headers.get('set-cookie')!)![1];
  account = await openAccount(c, d, owner, usd(100));
  await own('createAgent', [privateKeyToAccount(key).address, { perPayment: usd(5), daily: usd(20), monthly: usd(100), approvedPayeesOnly: false, modelsDaily: 0n }, usd(50), []]);
  id = (await call('GET', '/agents')).body.agents[0].id; await call('PATCH', `/agents/${id}`, { name: 'Scout', purpose: 'Finds papers' });
  agent = new Rovix({ account, agentId: 1, privateKey: key, apiUrl: origin, fetch: async (i, init) => handle(new Request(i as any, init)) });
});
afterAll(async () => { await closeDb(); c?.stop(); for (const k of ['ROVIX_LOCAL_IDENTITY', 'ROVIX_LOCAL_REPUTATION']) delete process.env[k]; });

describe('Rovix inside Claude and ChatGPT', () => {
  let token = '', refresh = '', app = '';
  it('tells an app without a sign-in where to go', async () => {
    const r = await rpc('', 'initialize'); expect(r.status).toBe(401); expect(r.head.get('www-authenticate')).toContain(`${origin}/.well-known/oauth-protected-resource/mcp`);
    const a: any = await (await oauth(new Request(`${origin}/.well-known/oauth-protected-resource/mcp`))).json(); expect(a).toMatchObject({ resource: `${origin}/mcp`, authorization_servers: [origin] });
    const b: any = await (await oauth(new Request(`${origin}/.well-known/oauth-authorization-server`))).json(); expect(b).toMatchObject({ issuer: origin, authorization_endpoint: `${origin}/app/allow`, code_challenge_methods_supported: ['S256'] });
    expect((await mcp(new Request(`${origin}/mcp`))).status).toBe(405);
  });

  it('only sends approvals to safe addresses the app registered', async () => {
    for (const bad of [undefined, [], ['http://evil.test/x'], ['javascript:alert(1)//'], ['data:text/html,x'], ['https://ok.test/#x']]) expect((await register(bad)).status).toBe(400);
    const { client_id } = (await register([back, 'http://localhost:1234/cb'])).body, { challenge } = pkce();
    expect((await call('POST', '/allow/describe', askFor(client_id, challenge))).body).toEqual({ name: 'Claude', goesTo: 'claude.example' });
    expect((await call('POST', '/allow', askFor(client_id, challenge, { redirect_uri: 'https://claude.example.evil.test/callback' }))).status).toBe(400);
    expect((await call('POST', '/allow', askFor(client_id, challenge, { redirect_uri: `${back}/more` }))).status).toBe(400);
    expect((await call('POST', '/allow', askFor(client_id, challenge, { code_challenge_method: 'plain' }))).status).toBe(400);
    expect((await call('POST', '/allow', askFor(client_id, challenge, { resource: 'https://other.test/mcp' }))).status).toBe(400);
    expect((await call('POST', '/allow', askFor(client_id, challenge, { redirect_uri: 'http://localhost:9999/cb' }))).status).toBe(200);
    expect((await call('POST', '/allow', askFor(client_id, challenge), { cookie: '' })).status).toBe(401);
    expect((await call('POST', '/allow', askFor(client_id, challenge), { origin: 'https://evil.test' })).status).toBe(403);
  });

  it('swaps a code for a token once, and only with the right proof', async () => {
    const x = await connect(); app = x.app; expect(x.to.searchParams.get('state')).toBe('st&te'); expect(x.to.searchParams.get('iss')).toBe(origin);
    const f = { grant_type: 'authorization_code', client_id: x.app, redirect_uri: back, code: x.code, code_verifier: x.p.verifier };
    const y = await connect(); expect((await form({ ...f, client_id: y.app, code: y.code })).status).toBe(400); expect((await form({ ...f, client_id: y.app, code: y.code, code_verifier: y.p.verifier })).status).toBe(400); // A wrong proof uses the code up.
    const r = await form(f); expect(r.status).toBe(200); token = r.body.access_token; refresh = r.body.refresh_token; expect((await form(f)).status).toBe(400);
    const stored = JSON.stringify(await (await db()).query('select * from oauth_tokens')); expect(stored).not.toContain(token); expect(stored).not.toContain(refresh);
  });

  it('shows the wallet, in words and as data', async () => {
    expect((await rpc(token, 'initialize', { protocolVersion: '2025-06-18' })).body.result).toMatchObject({ protocolVersion: '2025-06-18', serverInfo: { name: 'rovix' } });
    expect((await rpc(token, 'notifications/initialized', {}, null)).status).toBe(202);
    expect((await rpc(token, 'tools/list')).body.result.tools.map((t: any) => t.name)).toEqual(['wallet_dashboard', 'activity', 'pause_agent', 'rovix_budget', 'rovix_fetch', 'rovix_token_verdict', 'rovix_private_credit', 'rovix_private_ask', 'rovix_pay_request', 'rovix_pay_address', 'rovix_return_change']);
    const p = await agent.pay({ payee: user(9).address, amount: usd(2) }); expect(p.status).toBe('settled');
    const w = await tool(token, 'wallet_dashboard'); expect(w.structuredContent).toMatchObject({ inAccount: '$97.97', frozen: false, agents: [{ name: 'Scout', status: 'active', spentToday: '$2.03' }] }); expect(w.content[0].text).toContain('Scout (active)');
    expect((await tool(token, 'activity', { agent: 'scout' })).structuredContent.activity).toHaveLength(1); expect((await tool(token, 'activity', { agent: 'nobody' })).isError).toBe(true);
  });

  it('can pause an agent, and cannot pay unless it was given one', async () => {
    expect((await tool(token, 'pause_agent', { agent: 'Scout' })).content[0].text).toContain('paused'); expect((await call('GET', '/agents')).body.agents[0].status).toBe('held');
    await expect(agent.pay({ payee: user(9).address, amount: usd(1) })).rejects.toMatchObject({ code: 'agent_suspended' }); await call('PATCH', `/agents/${id}`, { held: false });
    // The token is for the MCP server only. The API does not know it.
    for (const [m, p] of [['GET', '/account'], ['PATCH', `/agents/${id}`], ['POST', `/agents/${id}/ai-key`]]) expect([401, 403]).toContain((await call(m, p, m === 'GET' ? undefined : {}, { cookie: '', authorization: `Bearer ${token}` })).status);
    expect((await rpc(token, 'tools/call', { name: 'pay', arguments: {} })).body.error.code).toBe(-32602);
    const no = await tool(token, 'rovix_pay_address', { payee: user(9).address, amount_usd: 1, idempotency_key: 'a' }); expect(no.isError).toBe(true); expect(no.content[0].text).toContain('can look at the account but not pay yet');
  });

  it('ends the connection when a refresh token is used twice, or the owner says so', async () => {
    const r = await form({ grant_type: 'refresh_token', client_id: app, refresh_token: refresh }); expect(r.status).toBe(200); expect((await rpc(r.body.access_token, 'ping')).status).toBe(200);
    expect((await form({ grant_type: 'refresh_token', client_id: app, refresh_token: refresh })).status).toBe(400); expect((await rpc(r.body.access_token, 'ping')).status).toBe(401);
    const x = await connect(), t = (await form({ grant_type: 'authorization_code', client_id: x.app, redirect_uri: back, code: x.code, code_verifier: x.p.verifier })).body.access_token; expect((await rpc(t, 'ping')).status).toBe(200);
    const [g] = (await call('GET', '/connections')).body.connections; expect(g.name).toBe('Claude'); expect((await call('DELETE', `/connections/${g.id}`)).status).toBe(200); expect((await rpc(t, 'ping')).status).toBe(401);
  });
});

describe('a public agent', () => {
  const uri = () => `${origin}/api/v1/identities/${id}`;
  it('is private until its owner registers it from their own wallet', async () => {
    expect((await call('GET', `/identities/${id}`)).status).toBe(404); expect(await sendStatements()).toBe(0);
    const other = await c.write(user(5), identity, TestIdentity.abi, 'register', [uri()]); expect((await call('POST', `/agents/${id}/identity`, { txHash: other.transactionHash })).status).toBe(409);
    const wrong = await c.write(owner, identity, TestIdentity.abi, 'register', ['https://evil.test/api/v1/identities/' + id]); expect((await call('POST', `/agents/${id}/identity`, { txHash: wrong.transactionHash })).status).toBe(409);
    const r = await c.write(owner, identity, TestIdentity.abi, 'register', [uri()]); expect((await call('POST', `/agents/${id}/identity`, { txHash: r.transactionHash })).body).toEqual({ number: '3' });
    expect((await call('GET', '/agents')).body.agents[0].identity).toBe('3');
    expect((await call('GET', `/identities/${id}`)).body).toMatchObject({ type: 'https://eips.ethereum.org/EIPS/eip-8004#registration-v1', name: 'Scout', registrations: [{ agentId: 3 }] });
  });

  it('gets one statement for each finished day, posted once, matching its hash on Base', async () => {
    expect(await sendStatements()).toBe(0); // Today is not over.
    await agent.pay({ payee: user(9).address, amount: usd(1) }); const q = await db();
    await q.query("update identities set created_at = now() - interval '3 days'"); await q.query("update receipts set created_at = now() - interval '1 day'");
    const from = await c.pub.getBlockNumber(); expect(await sendStatements()).toBe(1); expect(await sendStatements()).toBe(0);
    const [s] = (await call('GET', `/identities/${id}/record`)).body.statements; expect(s).toMatchObject({ receipts: 2, payments: 2, aiCalls: 0, paid: '3045000' }); expect(s.txHash).toMatch(/^0x/);
    const text = (await call('GET', `/statements/${s.id}`)).text; expect(keccak256(stringToHex(text))).toBe(s.hash); expect(text).not.toContain(user(9).address.slice(2)); expect(text.toLowerCase()).not.toContain(account.slice(2).toLowerCase());
    const logs = await c.pub.getLogs({ address: reputation, fromBlock: from }); const [e] = parseEventLogs({ abi: TestReputation.abi as any, logs }) as any[]; expect(e.args).toMatchObject({ agentId: 3n, value: 2n, tag1: 'rovix-statement', feedbackHash: s.hash }); expect(e.args.feedbackURI).toContain(`/api/v1/statements/${s.id}`); expect(logs).toHaveLength(1);
  });
});
