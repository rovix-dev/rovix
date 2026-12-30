import { randomBytes } from 'node:crypto';
import { evaluate } from '@/lib/policy';
import { FEATHERLESS, listModels } from '@/lib/featherless';
import { choose, costOf, fits, read, type ModelInfo } from '@/lib/router';
import { db, newId, type Query, type Row } from './db';
import { env } from './env';
import { ApiError } from './errors';
import { aiFee } from '@/lib/token';
import { feeBpsFor, standardFeeBps } from './fees';
import { L, balance, post } from './ledger';
import { earnedFor, earningsLeft } from './earn';
import { chargeModels, chargeStocks, policyState, sendEarnings } from './payments';
import { stockForAi } from './shares';
import { issueCallReceipt } from './receipts';
import { audit, rateLimit, sha256 } from './auth';
import { raise, settle as solved } from './watch';

/**
 * One key for over 100 open models, paid from the same balance and inside the same limits as every
 * other payment. The cost of a call is held before it is made and settled to what it really
 * was afterwards. Prompts and answers pass through and are never stored.
 */
export const AUTO = 'rovix/auto';
const notReady = () => new ApiError(503, 'models_not_ready', 'AI models are not switched on yet. Payments work as usual.');

// ------------------------------------------------------------------ what is on offer

let list: { at: number; models: ModelInfo[] } | undefined, asking: Promise<ModelInfo[]> | undefined;
export const forgetModels = () => { list = undefined; asking = undefined; keyWorks = null; };
/** Whether the service knew our key when it was last asked. Null where it does not say. */
let keyWorks: boolean | null = null;

const price = (...v: unknown[]) => { for (const x of v) { const n = typeof x === 'string' || typeof x === 'number' ? Number(x) : NaN; if (Number.isFinite(n) && n >= 0) return n; } return null; };

/** Reads the list the way OpenRouter, Vercel's gateway and others that copy them write it. A model without a price is left out, because it could not be billed. */
export function parseModels(body: any, auto: string[] = []): ModelInfo[] {
  const rows: any[] = Array.isArray(body?.data) ? body.data : [];
  return rows.flatMap((m) => {
    const input = price(m?.pricing?.prompt, m?.pricing?.input), output = price(m?.pricing?.completion, m?.pricing?.output), outputs: string[] = m?.architecture?.output_modalities ?? ['text'];
    if (typeof m?.id !== 'string' || input === null || output === null || (input === 0 && output === 0) || !outputs.includes('text') || (m.type && m.type !== 'language')) return [];
    if (m.expiration_date && new Date(m.expiration_date) < new Date()) return [];
    const context = Number(m.context_length ?? m.context_window) || 8192, ai = m.benchmarks?.artificial_analysis, score = price(ai?.intelligence_index, ai?.intelligence);
    // A list of its own, cheapest-to-best, stands in for benchmarks where the service gives none.
    const own = auto.indexOf(m.id);
    return [{ id: m.id, name: m.name ?? m.id, context, maxOutput: Number(m.top_provider?.max_completion_tokens ?? m.max_tokens) || Math.min(context, 16_384), input, output, accepts: m.architecture?.input_modalities ?? ['text'], supports: m.supported_parameters ?? m.tags?.map((t: string) => (t === 'tool-use' ? 'tools' : t)) ?? ['tools', 'response_format'], score: auto.length ? (own < 0 ? null : ((own + 1) / auto.length) * 100) : score }];
  });
}

export async function models(): Promise<ModelInfo[]> {
  const m = env().models; if (!m) throw notReady();
  if (list && Date.now() - list.at < 600_000) return list.models;
  asking ??= (async () => {
    let found: ModelInfo[], how = '';
    if (m.url === FEATHERLESS) { const l = await listModels(m.url, m.key); keyWorks = l.keyWorks; found = parseModels(l, m.auto); }
    else { const r = await fetch(`${m.url}/models`, { headers: { authorization: `Bearer ${m.key}` }, signal: AbortSignal.timeout(15_000), cache: 'no-store' }); found = r.ok ? parseModels(await r.json(), m.auto) : []; how = ` (${r.status})`; }
    if (!found.length) throw new Error(`the model list came back empty${how}`);
    list = { at: Date.now(), models: found }; return found;
  })().finally(() => { asking = undefined; });
  // A list from earlier today beats none.
  return asking.catch((e) => { if (list) return list.models; console.error('models:', (e as Error).message); throw new ApiError(503, 'models_unavailable', 'The model service is not answering. Try again in a moment.'); });
}
export const modelKeyWorks = () => keyWorks;
export const modelsReady = async () => (env().models ? (await models().then((m) => m.length, () => 0)) : 0);

// ------------------------------------------------------------------ keys

export async function createAgentKey(q: Query, agent: Row, by: { id: string | null; name: string }) {
  const secret = `rvx_ai_${randomBytes(24).toString('base64url')}`, id = newId('aik');
  // One working key per agent. Making a new one stops the old one.
  await q('update agent_keys set revoked_at = now() where agent_id = $1 and revoked_at is null', [agent.id]);
  await q('insert into agent_keys (id, agent_id, hint, hash) values ($1,$2,$3,$4)', [id, agent.id, secret.slice(-4), sha256(secret)]);
  await audit(q, by.id, by.name, 'ai_key_created', { agent: agent.id });
  return { id, secret, baseUrl: '/v1' };
}

export async function agentForKey(header: string | null): Promise<Row> {
  const secret = /^Bearer (rvx_ai_[\w-]{20,})$/.exec(header ?? '')?.[1], q = (await db()).query;
  const [a] = secret ? await q('select a.*, k.id as key_id from agent_keys k join agents a on a.id = k.agent_id where k.hash = $1 and k.revoked_at is null', [sha256(secret)]) : [];
  if (!a) throw new ApiError(401, 'invalid_api_key', "Send your agent's AI key, which starts with rvx_ai_.");
  await rateLimit(`ai:${a.id}`, 600, 60);
  await q("update agent_keys set last_used_at = now() where id = $1 and (last_used_at is null or last_used_at < now() - interval '1 minute')", [a.key_id]);
  return a;
}

// ------------------------------------------------------------------ one call

const micro = (usd: number) => BigInt(Math.max(1, Math.ceil(usd * 1e6 - 1e-9)));
/** What a model costs plus our fee, in USDC base units. Holding the token lowers the fee by the same share as on payments. */
export const charge = (usd: number, bps: number) => micro(usd * (1 + bps / 10_000));

async function feeFor(q: Query, account: string) {
  const [{ owner }] = await q('select owner from accounts where address = $1', [account]), [mine, all] = await Promise.all([feeBpsFor(q, owner), standardFeeBps()]);
  return aiFee(env().models!.feeBps, mine, all);
}

/**
 * AI is used first and charged on chain a little later, and an owner can take their money back in
 * between. So what an account may owe at once starts small and grows with what it has paid, and
 * money that was taken back counts four times. Past that, the charge comes before the next call.
 */
const MOST_TRUST = 25_000_000n, NEW_ACCOUNTS_MAY_OWE = 3_000_000n, AT_ONCE = 8, CROWDED = 16, AT_ONCE_WHEN_CROWDED = 2, CAREFUL = 20_000n;
const PAID = "(x.settled_tx is not null or exists (select 1 from payments p where p.id = x.charge_id and p.status = 'settled'))";
/** Many new accounts that owe and have never paid look the same as one person making them to use a little each. Then all new ones start at two cents and earn the rest as they pay, which takes seconds. */
async function manyUnpaid(q: Query) { const [n] = await q(`select coalesce(sum(greatest(x.held, x.price)), 0)::text as owed from ai_calls x where x.created_at > now() - interval '1 day' and x.status <> 'failed' and not ${PAID} and not exists (select 1 from ai_calls y join payments p on p.id = y.charge_id where y.account = x.account and p.status = 'settled')`); return BigInt(n.owed) > NEW_ACCOUNTS_MAY_OWE; }
async function standing(q: Query, account: string) {
  const [r] = await q(`select count(*) filter (where x.status = 'open' and x.created_at > now() - interval '6 minutes')::int as open, coalesce(sum(x.price) filter (where x.status = 'done' and ${PAID}), 0)::text as paid,
    coalesce(sum(case x.status when 'open' then x.held when 'written_off' then x.price * 4 else x.price end) filter (where not ${PAID}), 0)::text as owed, coalesce(sum(x.price) filter (where x.status = 'done' and not ${PAID}), 0)::text as due from ai_calls x where x.account = $1`, [account]);
  const paid = BigInt(r.paid), start = env().models!.trust, normal = start + paid / 8n, trust = paid < 1_000_000n && (await manyUnpaid(q)) && CAREFUL + paid < normal ? CAREFUL + paid : normal; return { open: r.open as number, paid, owed: BigInt(r.owed), due: BigInt(r.due), trust: trust < MOST_TRUST ? trust : start > MOST_TRUST ? start : MOST_TRUST };
}
const chargeNow = async (account: string) => { await chargeModels(false, account); await sendEarnings(false, account); await chargeStocks(false, account); };
/** After a call: anything near the most this account may owe is charged at once, so the next call does not have to wait for it. */
export async function chargeIfNear(call: string) { const q = (await db()).query, [c] = await q('select account from ai_calls where id = $1', [call]); if (!c) return; const account = c.account as string, s = await standing(q, account); if (s.due * 2n >= s.trust) await chargeNow(account); }

/** Before an owner takes money back: what is already used is charged first, if it is worth the network fee. Their money never waits for this. */
export async function settleUsed(account: string) { const q = (await db()).query; if ((await standing(q, account)).due >= 10_000n) await chargeNow(account).catch((e) => console.error('charging before a withdrawal:', e.message)); }

interface Open { id: string; model: ModelInfo; bps: number; maxTokens: number; held: bigint; inputTokens: number }

/** Checks every rule and holds the most this call could cost, all with the agent locked. */
async function open(agentId: string, asked: string, body: any, busy: string[] = []): Promise<Open> {
  const all = await models(), ask = read(body), d = await db();
  const model = asked === AUTO ? choose(all.filter((x) => !busy.includes(x.id)), ask) : all.find((m) => m.id === asked);
  if (!model) throw asked === AUTO ? new ApiError(400, 'no_model_fits', 'No model on offer can take this request. It may be too long, or need something none of them do.') : new ApiError(404, 'model_not_found', `There is no model called "${asked}". See /v1/models, or use ${AUTO}.`);
  // Asked for by name, tools and JSON are left to the model. If it cannot, it says so and the call is free.
  if (!fits(model, { ...ask, outputTokens: 1, needs: asked === AUTO ? ask.needs : { ...ask.needs, tools: false, json: false } })) throw new ApiError(400, 'model_cannot', `${model.id} cannot take this request. It may be too long for it, or hold images or files it does not handle.`);
  const [who] = await d.query('select * from agents where id = $1', [agentId]), account = who.account as string, [bps, earned, stock] = await Promise.all([feeFor(d.query, account), earnedFor(d.query, account), stockForAi(d.query, who)]); // Both read the chain, so they stay outside the lock.
  return d.tx(async (q) => {
    const [agent] = await q('select * from agents where id = $1 for update', [agentId]), state = await policyState(q, agent, 'account', '');
    if (!agent.models) throw new ApiError(403, 'models_not_allowed', 'The owner has not let this agent use AI models.');
    await q('select pg_advisory_xact_lock(hashtext($1))', [`ai:${account}`]); // What an account owes is shared by all its agents.
    const s = await standing(q, account), credit = s.trust > s.owed ? s.trust - s.owed : 0n;
    const least = (...v: bigint[]) => v.reduce((x, y) => (x < y ? x : y)), left = (x: bigint, y: bigint) => (x > y ? x - y : 0n);
    const wanted = (body.max_completion_tokens ?? body.max_tokens ?? 0) as number, cost = (out: number) => charge(costOf(model, ask.inputTokens, out), bps);
    const size = (money: bigint) => {
      const room = least(money, credit, left(agent.models_daily, state.aiToday), state.perPayment, left(state.daily, state.spentToday), left(state.monthly, state.spentThisMonth));
      let max = Math.min(wanted || 16_384, model.maxOutput, Math.max(1, model.context - ask.inputTokens)), cut = false;
      // Long answers are cut to what the agent can still afford, rather than refused.
      if (cost(max) > room && model.output > 0) { const spare = Number(room) / 1e6 / (1 + bps / 10_000) - ask.inputTokens * model.input; max = Math.floor(spare / model.output); cut = true; }
      const enough = max >= Math.min(wanted || 256, 256);
      return { max, enough, cut, amount: enough ? cost(max) : cost(Math.min(wanted || 256, 256)) };
    };
    // One call at a time per account decides what earnings are left. They pay when they cover the whole answer, or when the agent has nothing else.
    if (earned) await q('select pg_advisory_xact_lock(hashtext($1))', [`earnings:${account}`]);
    const spare = await earningsLeft(q, account, earned), own = size(state.allocated), lent = spare ? size(spare) : null, useLent = !!lent?.enough && (!lent.cut || !own.enough);
    // A stock steps in where the agent's own money falls short, as it does for payments.
    const sold = !useLent && !own.enough && stock?.left ? size(stock.left) : null, useStock = !!sold?.enough;
    const { max, amount } = useLent ? lent! : useStock ? sold! : own;
    const decision = evaluate({ ...state, ...(useLent ? { allocated: spare, reserved: 0n } : useStock ? { allocated: stock!.left, reserved: 0n } : {}), approvedPayeesOnly: false }, { category: 'models', amount, fee: 0n });
    if (!decision.ok) throw new ApiError(decision.check === 'funds' ? 402 : 403, decision.code, decision.message, { check: decision.check });
    if (state.aiToday + amount > agent.models_daily) throw new ApiError(403, 'over_ai_budget', 'This would go over what the owner lets this agent spend on AI in a day.', { check: 'daily' });
    // The service gives us so many places at once. When they are nearly gone, everyone gets fewer, so nobody gets none.
    const [{ n: everywhere }] = await q("select count(*)::int as n from ai_calls where status = 'open' and created_at > now() - interval '6 minutes'"), places = everywhere >= CROWDED ? AT_ONCE_WHEN_CROWDED : AT_ONCE;
    if (s.open >= places) throw new ApiError(429, 'too_many_at_once', places < AT_ONCE ? `It is busy right now, so ${places} AI calls can run at once for one account. Wait for one to finish.` : `Up to ${AT_ONCE} AI calls can run at once for one account. Wait for one to finish.`);
    if (amount > credit) throw new ApiError(402, 'charge_first', 'The AI this account has already used has to be charged first, and that did not go through. Check that its agents still have money set aside, then try again.');
    const id = newId('cal');
    await q('insert into ai_calls (id, account, agent_id, asked, model, held, source) values ($1,$2,$3,$4,$5,$6,$7)', [id, agent.account, agent.id, asked, model.id, amount, useLent ? 'earnings' : useStock ? 'stock' : 'agent']);
    if (!useLent && !useStock) await post(q, { type: 'ai_hold', account: agent.account, agentId: agent.id, paymentId: id, moves: [[L.agent(agent.id), L.held(agent.id), amount]] });
    return { id, model, bps, maxTokens: max, held: amount, inputTokens: ask.inputTokens };
  });
}

/** An answer with nothing in it is on us while it costs next to nothing. More than this many a day is no accident. */
const EMPTY_IS_FREE = 1_000n, EMPTY_A_DAY = 20;
/** Settle a call to what it really cost. `usage` is null when it never ran, and then it is free. `empty` means it ran and said nothing. Tells whether an empty one was free. */
export async function finish(id: string, usage: { input: number; output: number; usd: number; bps: number } | null, empty = false): Promise<boolean> {
  return (await db()).tx(async (q) => {
    const [c] = await q("select * from ai_calls where id = $1 and status = 'open' for update", [id]); if (!c) return false;
    const free = !!usage && empty && charge(usage.usd, usage.bps) <= EMPTY_IS_FREE && (await q("select count(*)::int as n from ai_calls where account = $1 and status = 'failed' and output_tokens > 0 and created_at > now() - interval '1 day'", [c.account]))[0].n < EMPTY_A_DAY;
    const [agent] = await q('select * from agents where id = $1 for update', [c.agent_id]);
    const lent = c.source !== 'agent', stillHeld = lent ? c.held : await balance(q, L.held(c.agent_id)), hold = c.held < stillHeld ? c.held : stillHeld, full = usage && !free ? charge(usage.usd, usage.bps) : 0n;
    // What was held is a guess. If it was low, the rest comes from what the agent still has, and never from beyond its limits.
    let spare = 0n;
    if (!lent && full > hold) { const s = await policyState(q, agent, 'account', ''); spare = [s.allocated, s.perPayment - hold, agent.models_daily - s.aiToday, s.daily - s.spentToday, s.monthly - s.spentThisMonth].reduce((x, y) => (x < y ? x : y)); if (spare < 0n) spare = 0n; }
    const price = full < hold + spare ? full : hold + spare, fromHold = price < hold ? price : hold;
    await q('update ai_calls set status = $2, input_tokens = $3, output_tokens = $4, price = $5, fee = $6, held = 0, finished_at = now() where id = $1', [id, usage && !free ? 'done' : 'failed', usage?.input ?? 0, usage?.output ?? 0, price, usage && !free && price > micro(usage.usd) ? price - micro(usage.usd) : 0n]);
    if (!lent) await post(q, { type: 'ai_usage', account: c.account, agentId: c.agent_id, paymentId: id, memo: c.model, moves: [[L.held(c.agent_id), L.ai(c.agent_id), fromHold], [L.agent(c.agent_id), L.ai(c.agent_id), price - fromHold], [L.held(c.agent_id), L.agent(c.agent_id), hold - fromHold]] });
    if (usage && price > 0n) await issueCallReceipt(q, id);
    return free;
  });
}

/**
 * Many open models think before they answer, and what they think counts as tokens. With little room,
 * all of it goes on thinking and nothing is said. So a short answer is asked for without it, unless
 * whoever is asking has said how much to think.
 */
const ROOM_TO_THINK = 1_000;
export const quietly = (url: string, body: any, maxTokens: number) => (url === FEATHERLESS && maxTokens < ROOM_TO_THINK && !['reasoning', 'reasoning_effort', 'chat_template_kwargs'].some((k) => body[k] !== undefined) ? { chat_template_kwargs: { enable_thinking: false } } : {});
const wordless = (m: any) => !(typeof m?.content === 'string' ? m.content.trim() : m?.content) && !m?.tool_calls?.length && !m?.function_call && !m?.refusal;
const emptyNote = (free: boolean) => `The model used its tokens thinking and wrote no answer.${free ? ' You were not charged.' : ''} Allow more tokens, or turn thinking off with "chat_template_kwargs": {"enable_thinking": false}.`;

/** What is passed on to the model. Anything else is left out, because we would be the ones paying for what it does. */
const KNOWN = ['messages', 'stream', 'temperature', 'top_p', 'top_k', 'min_p', 'stop', 'seed', 'tools', 'tool_choice', 'parallel_tool_calls', 'response_format', 'reasoning_effort', 'reasoning', 'chat_template_kwargs', 'frequency_penalty', 'presence_penalty', 'repetition_penalty', 'logit_bias', 'logprobs', 'top_logprobs'];
/** The host stops a request at five minutes. A call that is still going is ended and settled before that. */
const LONGEST = 285_000;
/** Streams that are still to be settled, so the host can be asked to wait for them. */
export const unsettled = new WeakMap<Response, Promise<void>>();

/** Whether the service last refused our key or our credit there. Starts as true, so a fresh server clears an old note. */
let troubled = true;
const counted = (o: Open, u: any, streamed: number) => {
  const input = Number(u?.prompt_tokens) || (u ? 0 : o.inputTokens), output = Number(u?.completion_tokens) || (u ? 0 : Math.ceil(streamed)), told = Number(u?.cost);
  return { input, output, usd: Number.isFinite(told) && told > 0 ? told : costOf(o.model, input, output), bps: o.bps };
};

export async function chat(agent: Row, body: any): Promise<Response> {
  const m = env().models; if (!m) throw notReady();
  if (!body || typeof body !== 'object' || !Array.isArray(body.messages) || !body.messages.length) throw new ApiError(400, 'invalid_request', 'Send a list of messages.');
  if (Number(body.n ?? 1) !== 1) throw new ApiError(400, 'invalid_request', 'Ask for one answer at a time. Leave n out.');
  for (const k of ['max_tokens', 'max_completion_tokens']) if (body[k] != null && !(Number.isInteger(body[k]) && body[k] > 0)) throw new ApiError(400, 'invalid_request', `${k} must be a whole number above zero.`);
  const began = Date.now(), name = typeof body.model === 'string' && body.model ? body.model : AUTO, asked = name === 'auto' ? AUTO : name, stop = new AbortController(), busy: string[] = [];
  const rest = Object.fromEntries(KNOWN.filter((k) => body[k] !== undefined).map((k) => [k, body[k]]));
  let o: Open, up: Response, waited = 0;
  const late = setTimeout(() => stop.abort(), LONGEST); (late as any).unref?.();
  for (;;) {
    try { o = await open(agent.id, asked, body, busy); } catch (e) {
      // Charged on the spot, which takes a few seconds on Base, and then the call goes ahead.
      if (e instanceof ApiError && e.code === 'charge_first' && waited++ < 4) {
        const q = (await db()).query, was = await standing(q, agent.account); if (was.due) { await chargeNow(agent.account).catch((x) => console.error('charging first:', x.message)); const is = await standing(q, agent.account); if (is.paid > was.paid) continue; }
        // Someone else may be charging it, or calls that are still running hold the rest. Worth a moment, but not if money was taken back.
        if (was.due || was.open) { await new Promise((ok) => setTimeout(ok, 1500)); continue; }
      }
      clearTimeout(late); if (busy.length && e instanceof ApiError && e.code === 'no_model_fits') throw new ApiError(503, 'models_busy', 'Every model that fits is busy. Try again in a moment. You were not charged.'); throw e; }
    let answer: Response | undefined;
    try {
      answer = await fetch(`${m.url}/chat/completions`, { method: 'POST', signal: stop.signal, headers: { authorization: `Bearer ${m.key}`, 'content-type': 'application/json' },
        body: JSON.stringify({ ...rest, ...quietly(m.url, body, o.maxTokens), model: o.model.id, max_tokens: o.maxTokens, user: sha256(agent.id).slice(0, 32), ...(body.stream ? { stream_options: { include_usage: true } } : {}), ...(m.url === FEATHERLESS ? {} : { usage: { include: true } }) }) });
    } catch (e) { console.error('model service:', (e as Error).message); }
    if (answer?.ok && answer.body) { up = answer; if (troubled) { troubled = false; await solved((await db()).query, 'ai_key').catch(() => {}); } break; }
    await finish(o.id, null); if (stop.signal.aborted) throw new ApiError(504, 'took_too_long', 'The model took too long. You were not charged. Ask for a shorter answer, or stream it.');
    const status = answer?.status ?? 502, said = await answer?.json().catch(() => null), full = status === 429 || status === 503, theirs = status >= 500 || [401, 402, 403].includes(status);
    if ([401, 402, 403].includes(status)) { troubled = true; await raise((await db()).query, 'ai_key', `It answered ${status}.`); }
    if (theirs || full) console.error('model service answered', status, 'for', o.model.id, JSON.stringify(said)?.slice(0, 300));
    // Busy or down is about one model. rovix/auto was asked for any, so it takes the next one.
    if (asked === AUTO && (full || status >= 500) && busy.push(o.model.id) < 3 && Date.now() - began < 200_000) continue;
    if (full) throw new ApiError(status, 'models_busy', `${o.model.id} is busy. Try again in a moment, or use ${AUTO}. You were not charged.`);
    throw new ApiError(theirs ? 502 : status, theirs ? 'models_unavailable' : 'model_refused', theirs ? 'The model service could not take this. You were not charged.' : String(said?.error?.message ?? said?.message ?? 'The model refused this request.').slice(0, 300));
  }
  const headers = { 'x-rovix-model': o.model.id, 'x-rovix-call': o.id, 'cache-control': 'no-store' };
  if (!body.stream) {
    const out: any = await up.json().catch(() => null); clearTimeout(late);
    if (!out?.choices) { await finish(o.id, null); throw new ApiError(502, 'models_unavailable', 'The model service sent something that could not be read. You were not charged.'); }
    const empty = wordless(out.choices[0]?.message), free = await finish(o.id, counted(o, out.usage, JSON.stringify(out.choices).length / 4), empty);
    const [{ price }] = await (await db()).query('select price from ai_calls where id = $1', [o.id]);
    return Response.json({ ...out, model: o.model.id, usage: { ...out.usage, cost: Number(price) / 1e6, cost_details: undefined }, ...(empty ? { rovix: { charged: !free, note: emptyNote(free) } } : {}) }, { headers });
  }
  // Passed on as it arrives. The last piece carries the usage, and the price is settled when it ends, however it ends.
  let letters = 0, pieces = 0, wrote = false, usage: any = null, rest_ = '', settled: Promise<void> | undefined, done_: () => void; const closed = new Promise<void>((ok) => { done_ = ok; });
  // Leaving early is not the model failing: what it read and wrote until then is paid for.
  const end = (left = false) => (settled ??= finish(o.id, pieces || usage || left ? counted(o, usage, Math.max(letters / 4, pieces)) : null, !left && !wrote).then(() => {}).finally(() => { clearTimeout(late); done_(); })), read_ = new TextDecoder(), reader = up.body!.getReader();
  const look = (t: string) => { const lines = (rest_ + t).split('\n'); rest_ = lines.pop()!; for (const l of lines) if (l.startsWith('data: ') && l[6] === '{') try { const j = JSON.parse(l.slice(6)); if (j.usage) usage = j.usage; const x = j.choices?.[0]?.delta; if (x) { const n = (x.content?.length ?? 0) + (x.reasoning_content ?? x.reasoning ?? '').length + (x.tool_calls ? JSON.stringify(x.tool_calls).length : 0); letters += n; if (n) pieces++; if (!wordless(x)) wrote = true; } } catch {} };
  const stream = new ReadableStream<Uint8Array>({
    async pull(c) { try { const { done, value } = await reader.read(); if (done) { await end(); c.close(); return; } look(read_.decode(value, { stream: true })); c.enqueue(value); } catch (e) { await end(stop.signal.aborted); c.error(e); } },
    async cancel() { stop.abort(); await end(true); },
  });
  // The reader may be gone without a word, and then nothing above runs again. This still does.
  stop.signal.addEventListener('abort', () => void end(true));
  const res = new Response(stream, { headers: { ...headers, 'content-type': 'text/event-stream; charset=utf-8' } });
  unsettled.set(res, closed); return res;
}

/** Calls whose server went away before it could settle them. Nobody pays for those. */
export async function closeLost() {
  const rows = await (await db()).query("select id from ai_calls where status = 'open' and created_at < now() - interval '10 minutes' limit 200");
  for (const r of rows) await finish(r.id, null);
  // Used, then the owner took the money back before it was charged. Nothing is left to charge, so it is closed here and not left waiting.
  await (await db()).query("update ai_calls c set status = 'written_off' from ledger_accounts l where l.id = 'agent:' || c.agent_id || ':ai' and l.balance = 0 and c.source = 'agent' and c.status = 'done' and c.charge_id is null and c.price > 0");
  return rows.length;
}

export const callView = (c: Row) => ({ id: c.id, agentId: c.agent_id, agentName: c.agent_name, asked: c.asked, model: c.model, inputTokens: c.input_tokens, outputTokens: c.output_tokens, price: c.price, status: c.status, fromEarnings: c.source === 'earnings', fromStock: c.source === 'stock', receiptId: c.receipt_id ?? null, collected: c.status !== 'written_off', createdAt: c.created_at });
