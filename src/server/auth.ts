import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { getAddress, isAddress, type Address, type Hex, verifyMessage } from 'viem';
import { createSiweMessage, parseSiweMessage } from 'viem/siwe';
import { requestMessage } from '@rovix/sdk';
import { db, newId, type Query, type Row } from './db';
import { env } from './env';
import { lower, pub } from './chain';
import { ApiError } from './errors';

export const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');
export const sameSecret = (a: string, b: string) => timingSafeEqual(createHash('sha256').update(a).digest(), createHash('sha256').update(b).digest());

export const SESSION_COOKIE = 'rovix_session';
const SESSION_DAYS = 7;

export async function startSignIn(address: string, origin: string) {
  if (!isAddress(address, { strict: false })) throw new ApiError(400, 'invalid_address', 'That is not a wallet address.');
  const d = await db(), nonce = randomBytes(16).toString('hex');
  await d.query("insert into auth_nonces (nonce, expires_at) values ($1, now() + interval '10 minutes')", [nonce]);
  await d.query('delete from auth_nonces where expires_at < now()');
  const url = new URL(origin);
  return createSiweMessage({ address: getAddress(address), chainId: env().network.id, domain: url.host, uri: origin, nonce, version: '1', statement: 'Sign in to Rovix. This does not move money or change any permission.', issuedAt: new Date(), expirationTime: new Date(Date.now() + 600_000) });
}

export async function finishSignIn(message: string, signature: Hex, origin: string): Promise<{ token: string; maxAge: number }> {
  const m = parseSiweMessage(message), bad = new ApiError(401, 'sign_in_failed', 'The signature could not be verified. Try signing in again.');
  if (!m.address || !m.nonce || m.domain !== new URL(origin).host || m.chainId !== env().network.id || (m.expirationTime && m.expirationTime < new Date())) throw bad;
  const d = await db();
  // Used up before checking the signature, so a nonce never gets a second try.
  if (!(await d.query('delete from auth_nonces where nonce = $1 and expires_at > now() returning 1', [m.nonce])).length) throw bad;
  if (!(await pub().verifyMessage({ address: m.address, message, signature }).catch(() => false))) throw bad;
  const wallet = lower(m.address);
  await d.query('insert into developers (id, wallet) values ($1,$2) on conflict (wallet) do nothing', [newId('dev'), wallet]);
  const [dev] = await d.query('select id from developers where wallet = $1', [wallet]);
  const token = randomBytes(32).toString('base64url');
  await d.query("insert into sessions (hash, developer_id, expires_at) values ($1,$2, now() + make_interval(days => $3))", [sha256(token), dev.id, SESSION_DAYS]);
  await d.query('delete from sessions where expires_at < now()');
  await audit(d.query, dev.id, wallet, 'signed_in');
  return { token, maxAge: SESSION_DAYS * 86400 };
}

export async function sessionDeveloper(token: string | undefined): Promise<Row | null> {
  if (!token) return null;
  const [r] = await (await db()).query('select d.* from sessions s join developers d on d.id = s.developer_id where s.hash = $1 and s.expires_at > now()', [sha256(token)]);
  return r ?? null;
}
/** The account this wallet owns now. Someone who gave theirs away can sign in, but no longer sees it. */
export const accountFor = async (dev: Row): Promise<Row | undefined> => (await (await db()).query('select * from accounts where developer_id = $1 and owner = $2', [dev.id, dev.wallet]))[0];
export const endSession = async (token: string) => { await (await db()).query('delete from sessions where hash = $1', [sha256(token)]); };

export async function createApiKey(developer: Row, name: string, scopes: string[]) {
  const secret = `rvx_${env().network.testnet ? 'test' : 'live'}_${randomBytes(24).toString('base64url')}`, id = newId('key');
  const q = (await db()).query;
  await q('insert into api_keys (id, developer_id, name, hint, hash, scopes) values ($1,$2,$3,$4,$5,$6)', [id, developer.id, name, secret.slice(-4), sha256(secret), scopes]);
  await audit(q, developer.id, developer.wallet, 'api_key_created', { id, name, scopes });
  return { id, secret };
}

export async function keyDeveloper(secret: string, scope: string): Promise<Row> {
  const q = (await db()).query;
  const [k] = await q('select k.id as key_id, k.scopes, d.* from api_keys k join developers d on d.id = k.developer_id where k.hash = $1 and k.revoked_at is null', [sha256(secret)]);
  if (!k) throw new ApiError(401, 'invalid_api_key', 'This API key is wrong or has been revoked.');
  if (!k.scopes.includes(scope)) throw new ApiError(403, 'missing_scope', `This API key does not have the "${scope}" permission.`);
  await q("update api_keys set last_used_at = now() where id = $1 and (last_used_at is null or last_used_at < now() - interval '1 minute')", [k.key_id]);
  return k;
}

/** Agents prove who they are by signing each request with the same key that signs payments. */
export async function signedAgent(h: Headers, method: string, path: string, body: string): Promise<Row> {
  const account = h.get('x-rovix-account'), id = h.get('x-rovix-agent'), ts = h.get('x-rovix-timestamp'), sig = h.get('x-rovix-signature');
  if (!account || !id || !ts || !sig) throw new ApiError(401, 'signature_required', 'Sign this request with the agent key.');
  if (!isAddress(account, { strict: false }) || !/^\d{1,18}$/.test(id) || !/^\d{10}$/.test(ts) || !/^0x[0-9a-f]+$/i.test(sig)) throw new ApiError(400, 'bad_signature_headers', 'The signature headers are not in the right format.');
  if (Math.abs(Date.now() / 1000 - Number(ts)) > 90) throw new ApiError(401, 'stale_signature', "The request's timestamp is too old. Check the clock on the agent's machine.");
  const [agent] = await (await db()).query('select * from agents where account = $1 and chain_id_num = $2', [lower(account), id]);
  if (!agent) throw new ApiError(401, 'unknown_agent', 'No agent matches this account and ID.');
  const ok = await pub().verifyMessage({ address: agent.signer as Address, message: requestMessage(method, path, body, ts), signature: sig as Hex }).catch(() => false);
  if (!ok) throw new ApiError(401, 'bad_signature', "The signature does not match this agent's key.");
  return agent;
}

/** The agent whose key signed this, for one that has not been told its account yet. */
export async function linkedAgent(h: Headers, path: string): Promise<Row> {
  const signer = h.get('x-rovix-signer'), ts = h.get('x-rovix-timestamp'), sig = h.get('x-rovix-signature');
  if (!signer || !ts || !sig) throw new ApiError(401, 'signature_required', 'Sign this request with the agent key.');
  if (!isAddress(signer, { strict: false }) || !/^\d{10}$/.test(ts) || !/^0x[0-9a-f]{130}$/i.test(sig)) throw new ApiError(400, 'bad_signature_headers', 'The signature headers are not in the right format.');
  if (Math.abs(Date.now() / 1000 - Number(ts)) > 90) throw new ApiError(401, 'stale_signature', "The request's timestamp is too old. Check the clock on the agent's machine.");
  if (!(await verifyMessage({ address: signer as Address, message: requestMessage('GET', path, '', ts), signature: sig as Hex }).catch(() => false))) throw new ApiError(401, 'bad_signature', 'The signature does not match this key.');
  const [agent] = await (await db()).query("select * from agents where signer = $1 and status <> 'disabled' order by created_at limit 1", [lower(signer)]);
  if (!agent) throw new ApiError(404, 'not_linked', 'No owner has approved this agent yet.');
  return agent;
}

export const audit = (q: Query, developerId: string | null, actor: string, action: string, detail: object = {}) =>
  q('insert into audit_log (developer_id, actor, action, detail) values ($1,$2,$3,$4)', [developerId, actor, action, JSON.stringify(detail)]);

export async function rateLimit(key: string, max: number, windowSeconds: number) {
  const start = Math.floor(Date.now() / 1000 / windowSeconds) * windowSeconds;
  const [r] = await (await db()).query(
    `insert into rate_limits (key, window_start, hits) values ($1,$2,1) on conflict (key) do update set
     hits = case when rate_limits.window_start = $2 then rate_limits.hits + 1 else 1 end, window_start = $2 returning hits`, [key, start]);
  if (r.hits > max) throw new ApiError(429, 'rate_limited', 'Too many requests. Wait a moment and try again.', { retryAfter: start + windowSeconds - Math.floor(Date.now() / 1000) });
}
