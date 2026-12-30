import { createHash, randomBytes } from 'node:crypto';
import { sameSecret, sha256 } from './auth';
import { db, newId, type Row } from './db';
import { ApiError } from './errors';
import { hostedAgent } from './hosted';

/**
 * Signing an app in to the hosted MCP server: OAuth 2.1 with PKCE, as the MCP specification
 * asks. An app introduces itself, the owner approves it in the console, and it gets short
 * tokens that only work here. Secrets are stored only as hashes.
 */
const HOUR = 3600, REFRESH_DAYS = 60;
const secret = (kind: string) => `rvx_${kind}_${randomBytes(32).toString('base64url')}`;

/** Where an approval may be sent. The console shows this address to the owner, because an app can call itself anything. */
export function safeRedirect(uri: string): boolean {
  try { const u = new URL(uri); if (u.hash) return false; if (u.protocol === 'https:') return true; if (u.protocol === 'http:') return ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname); return /^[a-z][a-z0-9.+-]{2,}:$/.test(u.protocol) && !['javascript:', 'data:', 'vbscript:', 'file:', 'blob:', 'about:'].includes(u.protocol) && uri.includes('://'); } catch { return false; }
}
export async function register(body: any): Promise<object> {
  const uris = body?.redirect_uris, name = String(body?.client_name ?? 'An app').replace(/\p{C}/gu, '').trim().slice(0, 60) || 'An app';
  if (!Array.isArray(uris) || !uris.length || uris.length > 10 || !uris.every((u) => typeof u === 'string' && u.length < 500 && safeRedirect(u))) throw new ApiError(400, 'invalid_redirect_uri', 'Send redirect_uris that use https, localhost or an app scheme.');
  const id = newId('app'); await (await db()).query('insert into oauth_clients (id, name, redirect_uris) values ($1,$2,$3)', [id, name, uris]);
  return { client_id: id, client_id_issued_at: Math.floor(Date.now() / 1000), client_name: name, redirect_uris: uris, grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'], token_endpoint_auth_method: 'none' };
}

export interface Ask { client_id: string; redirect_uri: string; code_challenge: string; code_challenge_method?: string; response_type?: string; resource?: string; state?: string }
async function client(a: Ask, origin: string): Promise<Row> {
  const [c] = await (await db()).query('select * from oauth_clients where id = $1', [a.client_id]);
  // Localhost ports change on every run, so there the port is not compared.
  const bare = (u: string) => { try { const x = new URL(u); if (x.protocol === 'http:') x.port = ''; return x.href; } catch { return ''; } };
  if (!c || !c.redirect_uris.some((u: string) => bare(u) === bare(a.redirect_uri))) throw new ApiError(400, 'unknown_app', 'This request did not come from an app Rovix knows. Start again from the app.');
  if (a.response_type !== 'code' || a.code_challenge_method !== 'S256' || !/^[\w-]{43}$/.test(a.code_challenge ?? '')) throw new ApiError(400, 'invalid_request', 'The app did not ask in a way Rovix supports. Update the app and try again.');
  if (a.resource && a.resource.replace(/\/+$/, '') !== `${origin}/mcp` && a.resource.replace(/\/+$/, '') !== origin) throw new ApiError(400, 'wrong_resource', 'The app asked for something that is not on this site.');
  return c;
}
export async function describe(a: Ask, origin: string) { const c = await client(a, origin), u = new URL(a.redirect_uri); return { name: c.name as string, goesTo: u.protocol.startsWith('http') ? u.host : `the ${u.protocol.slice(0, -1)} app` }; }
export async function approve(dev: Row, a: Ask, origin: string, agentId: string | null = null): Promise<string> {
  if (agentId) await hostedAgent(dev, agentId);
  const c = await client(a, origin), code = secret('code'), id = newId('gnt');
  await (await db()).tx(async (q) => {
    await q('insert into oauth_grants (id, developer_id, client_id, agent_id) values ($1,$2,$3,$4)', [id, dev.id, c.id, agentId]);
    await q("insert into oauth_codes (hash, grant_id, redirect_uri, challenge, expires_at) values ($1,$2,$3,$4, now() + interval '5 minutes')", [sha256(code), id, a.redirect_uri, a.code_challenge]);
  });
  const to = new URL(a.redirect_uri); to.searchParams.set('code', code); to.searchParams.set('iss', origin); if (a.state) to.searchParams.set('state', a.state);
  return to.href;
}

const bad = (code = 'invalid_grant', why = 'This sign-in has expired or was already used. Connect again.') => new ApiError(400, code, why);
async function issue(q: any, grant: string) {
  const access = secret('mcp'), refresh = secret('ref');
  await q("insert into oauth_tokens (hash, grant_id, kind, expires_at) values ($1,$3,'access', now() + make_interval(secs => $4)), ($2,$3,'refresh', now() + make_interval(days => $5))", [sha256(access), sha256(refresh), grant, HOUR, REFRESH_DAYS]);
  return { access_token: access, token_type: 'Bearer', expires_in: HOUR, refresh_token: refresh, scope: 'wallet' };
}
export async function token(f: URLSearchParams): Promise<object> {
  const d = await db(), id = f.get('client_id') ?? '';
  if (f.get('grant_type') === 'authorization_code') {
    // Used up whatever happens next, so a code never gets a second try.
    const [c] = await d.query('delete from oauth_codes c using oauth_grants g where c.hash = $1 and g.id = c.grant_id returning c.*, g.client_id, g.revoked_at, c.expires_at < now() as late', [sha256(f.get('code') ?? '')]);
    const proof = createHash('sha256').update(f.get('code_verifier') ?? '').digest('base64url');
    if (!c || c.late || c.revoked_at || c.client_id !== id || c.redirect_uri !== f.get('redirect_uri') || !sameSecret(proof, c.challenge)) throw bad();
    return d.tx((q) => issue(q, c.grant_id));
  }
  if (f.get('grant_type') === 'refresh_token') return d.tx(async (q) => {
    const [t] = await q("select t.*, g.client_id, g.revoked_at, t.expires_at < now() as late from oauth_tokens t join oauth_grants g on g.id = t.grant_id where t.hash = $1 and t.kind = 'refresh' for update of t", [sha256(f.get('refresh_token') ?? '')]);
    if (!t || t.late || t.revoked_at || t.client_id !== id) return { fail: true };
    // A refresh token works once. Seeing it again means someone copied it, so the whole connection ends.
    if (t.used_at) { await q('update oauth_grants set revoked_at = now() where id = $1', [t.grant_id]); return { fail: true }; }
    await q('update oauth_tokens set used_at = now() where hash = $1', [t.hash]); await q("delete from oauth_tokens where grant_id = $1 and expires_at < now()", [t.grant_id]);
    return issue(q, t.grant_id);
  }).then((r: any) => { if (r.fail) throw bad(); return r; });
  throw bad('unsupported_grant_type', 'Use authorization_code or refresh_token.');
}

/** Whose connection a token belongs to. */
export async function holder(header: string | null): Promise<Row | null> {
  const t = /^Bearer (rvx_mcp_[\w-]+)$/.exec(header ?? '')?.[1]; if (!t) return null;
  const d = await db(), [r] = await d.query("select v.*, g.id as grant_id, g.agent_id as pays_as from oauth_tokens t join oauth_grants g on g.id = t.grant_id join developers v on v.id = g.developer_id where t.hash = $1 and t.kind = 'access' and t.expires_at > now() and g.revoked_at is null", [sha256(t)]);
  if (r) await d.query("update oauth_grants set last_used_at = now() where id = $1 and (last_used_at is null or last_used_at < now() - interval '1 minute')", [r.grant_id]);
  return r ?? null;
}
export const connections = async (dev: Row) => (await (await db()).query('select g.id, c.name, g.agent_id as "agentId", a.name as "agentName", g.created_at as "createdAt", g.last_used_at as "lastUsedAt" from oauth_grants g join oauth_clients c on c.id = g.client_id left join agents a on a.id = g.agent_id where g.developer_id = $1 and g.revoked_at is null and exists (select 1 from oauth_tokens where grant_id = g.id) order by g.created_at desc', [dev.id]));
/** Which agent an app pays as, or none. */
export async function payAs(dev: Row, id: string, agentId: string | null) { if (agentId) await hostedAgent(dev, agentId); return (await (await db()).query('update oauth_grants set agent_id = $3 where id = $1 and developer_id = $2 and revoked_at is null returning id', [id, dev.id, agentId])).length > 0; }
export const disconnect = async (dev: Row, id: string) => (await (await db()).query('update oauth_grants set revoked_at = now() where id = $1 and developer_id = $2 and revoked_at is null returning id', [id, dev.id])).length > 0;
