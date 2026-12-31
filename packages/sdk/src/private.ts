import type { PrivateKeyAccount } from 'viem/accounts';
import { RovixError } from './errors';

/**
 * Private AI, from Venice. The agent signs in with its own wallet and pays with prepaid credit, so
 * there is no account and no API key. Questions go straight from here to Venice: Rovix sees
 * the payment for the credit and nothing that is asked.
 */
export const VENICE = 'https://api.venice.ai/api/v1';
const SITE = 'api.venice.ai', CHAIN = 8453;

export interface PrivateModel { id: string; name: string; context: number | null; /** Dollars for a million tokens in and out. */ inputPrice: number; outputPrice: number; isDefault: boolean }
export interface PrivateCredit { /** Dollars of credit left at Venice. */ balance: number; /** Whether that is enough to ask something. */ ready: boolean; /** The least that can be bought, in dollars. */ minimum: number }
export interface PrivateMessage { role: 'system' | 'user' | 'assistant'; content: string }
export interface PrivateAnswer { text: string; model: string; /** What this answer cost by Venice's listed price, in dollars. Null where Venice did not count the tokens. */ cost: number | null; /** Credit left, in dollars, where Venice said. */ left: number | null; /** True where the answer hit the length limit. */ cut: boolean }

/** A fresh sign-in for one request. Venice takes each one once, within five minutes. */
export async function signIn(signer: PrivateKeyAccount): Promise<string> {
  const at = new Date(), nonce = Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join('');
  const m = { domain: SITE, address: signer.address, statement: 'Sign in to Venice AI', uri: `https://${SITE}`, version: '1', chainId: `eip155:${CHAIN}`, type: 'eip191', nonce, issuedAt: at.toISOString(), expirationTime: new Date(at.getTime() + 240_000).toISOString() };
  const message = `${m.domain} wants you to sign in with your Ethereum account:\n${m.address}\n\n${m.statement}\n\nURI: ${m.uri}\nVersion: ${m.version}\nChain ID: ${CHAIN}\nNonce: ${nonce}\nIssued At: ${m.issuedAt}\nExpiration Time: ${m.expirationTime}`;
  return btoa(JSON.stringify({ ...m, signature: await signer.signMessage({ message }) }));
}

const number = (v: unknown) => { const n = typeof v === 'number' || (typeof v === 'string' && v.trim()) ? Number(v) : NaN; return Number.isFinite(n) ? n : null; };
const said = (b: any) => { const m = b?.error?.message ?? b?.error ?? b?.message; return typeof m === 'string' ? `: ${m.replace(/\s+/g, ' ').slice(0, 300)}` : '.'; };
async function reach(http: typeof fetch, path: string, init?: RequestInit) {
  try { return await http(`${VENICE}${path}`, init); } catch (e) { throw new RovixError('venice_unreachable', `Venice could not be reached: ${(e as Error).message}`); }
}
function failed(status: number, body: any): RovixError {
  if (status === 401 || status === 403) return new RovixError('venice_refused', `Venice did not accept this agent's sign-in${said(body)}`, status);
  if (status === 429) return new RovixError('venice_busy', 'Venice is busy or this agent asked too often. Try again in a minute.', status);
  return new RovixError('venice_error', `Venice answered with status ${status}${said(body)}`, status);
}

/** Models with their safety training taken out. They can be asked by name, and are never picked for anyone. */
const LOOSE = /uncensored|unrestricted|abliterat|heretic|role-?play/i, USUAL = ['default', 'default_code', 'default_reasoning', 'default_vision'];
/**
 * Only models Venice marks as private and that are switched on. Anonymized ones pass the question on to
 * another company, so they are left out. So are those that only take questions encrypted for them.
 */
export async function listPrivate(http: typeof fetch): Promise<PrivateModel[]> {
  const r = await reach(http, '/models?type=text'), b: any = await r.json().catch(() => null);
  if (!r.ok || !Array.isArray(b?.data)) throw failed(r.status, b);
  const found: (PrivateModel & { traits: string[] })[] = b.data.flatMap((m: any) => {
    const s = m?.model_spec, inputPrice = number(s?.pricing?.input?.usd), outputPrice = number(s?.pricing?.output?.usd);
    if (typeof m?.id !== 'string' || (m.type && m.type !== 'text') || s?.privacy !== 'private' || s.offline === true || s.capabilities?.supportsE2EE === true || inputPrice === null || outputPrice === null) return [];
    return [{ id: m.id, name: typeof s.name === 'string' ? s.name : m.id, context: number(s.availableContextTokens), inputPrice, outputPrice, isDefault: false, traits: Array.isArray(s.traits) ? s.traits : [] }];
  });
  // Venice's own first choice, unless that is a loose one. Then the next it recommends for something.
  const calm = found.filter((m) => !LOOSE.test(`${m.id} ${m.name}`)), usual = USUAL.map((t) => calm.find((m) => m.traits.includes(t))).find(Boolean) ?? calm[0];
  return found.map(({ traits: _, ...m }) => ({ ...m, isDefault: m.id === usual?.id }));
}

export async function readCredit(http: typeof fetch, signer: PrivateKeyAccount): Promise<PrivateCredit> {
  const r = await reach(http, `/x402/balance/${signer.address}`, { headers: { accept: 'application/json', 'sign-in-with-x': await signIn(signer) } }), b: any = await r.json().catch(() => null), v = b?.data ?? b, balance = number(v?.balanceUsd);
  if (!r.ok || balance === null) throw failed(r.status, b);
  return { balance, ready: v.canConsume === true, minimum: number(v.minimumTopUpUsd) ?? 5 };
}

/** One question. Never tries again by itself, because each try would be charged. */
export async function askPrivate(http: typeof fetch, signer: PrivateKeyAccount, model: PrivateModel, messages: PrivateMessage[], maxTokens: number): Promise<PrivateAnswer> {
  const r = await reach(http, '/chat/completions', {
    method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json', 'sign-in-with-x': await signIn(signer) },
    // Searching the web would send the question on to someone else, so it stays off.
    body: JSON.stringify({ model: model.id, messages, max_completion_tokens: maxTokens, stream: false, venice_parameters: { enable_web_search: 'off', include_venice_system_prompt: false, strip_thinking_response: true } }),
  }), b: any = await r.json().catch(() => null);
  if (r.status === 402) { const has = number(b?.currentBalanceUsd); throw new RovixError('credit_needed', `This agent needs Venice credit first${has ? `. It has $${has.toFixed(2)}, which is too little` : ''}.`, 402); }
  const c = b?.choices?.[0], text = c?.message?.content;
  if (!r.ok || !c) throw failed(r.status, b);
  const i = number(b.usage?.prompt_tokens), o = number(b.usage?.completion_tokens);
  return { text: typeof text === 'string' ? text : '', model: model.id, cost: i === null || o === null ? null : (i * model.inputPrice + o * model.outputPrice) / 1e6, left: number(r.headers.get('x-balance-remaining')), cut: c.finish_reason === 'length' };
}
