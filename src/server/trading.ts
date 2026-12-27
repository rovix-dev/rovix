import { parseAbi } from 'viem';
import { MARKETS, PLANS, backtest, dayOf, decide, equity, marketOf, newBook, roll, stopped, trade, worth, type Book, type DeskLimits, type Order, type Plan, type Quote } from '@/lib/trading';
import { db, newId, type Query, type Row } from './db';
import { env } from './env';
import { ApiError, notFound } from './errors';
import { pub } from './chain';

/**
 * Practice trading: real prices, pretend money. A desk belongs to one agent, keeps to the
 * limits its owner set, and trades at the price of the real pool on Base with its real fee.
 * It touches no wallet, no contract and no ledger.
 */
const feedAbi = parseAbi(['function latestRoundData() view returns (uint80, int256, uint256, uint256, uint80)']), poolAbi = parseAbi(['function slot0() view returns (uint160)', 'function fee() view returns (uint24)']);
const BACK = 120, LEAST_DAYS = 30, DAY = 86_400_000;

/** On a local chain there are no markets, so tests and the demo bring their own closes. The last one is the price now. */
const local = (): Record<string, number[]> | null => (env().network.id === 31337 ? JSON.parse(process.env.ROVIX_LOCAL_PRICES ?? '{}') : null);
const eight = (n: number) => BigInt(Math.round(n * 1e8));

let cache: { at: number; quotes: Map<string, Quote & { at: number }> } | undefined;
export const forgetPrices = () => { cache = undefined; };
/** Feed, pool price and fee of every market, read together. A market with no recent price is left out. */
export async function quotes(): Promise<Map<string, Quote & { at: number }>> {
  if (cache && Date.now() - cache.at < 15_000) return cache.quotes;
  const out = new Map<string, Quote & { at: number }>(), mine = local();
  if (mine) for (const [m, p] of Object.entries(mine)) out.set(m, { feed: eight(p.at(-1)!), pool: eight(p.at(-1)!), feePpm: 500, at: Date.now() });
  else {
    const usdc = BigInt(env().network.usdc!), res = await pub().multicall({ allowFailure: true, contracts: MARKETS.flatMap((m) => [{ address: m.feed, abi: feedAbi, functionName: 'latestRoundData' }, { address: m.pool, abi: poolAbi, functionName: 'slot0' }, { address: m.pool, abi: poolAbi, functionName: 'fee' }]) as any });
    MARKETS.forEach((m, i) => {
      const [f, s, fee] = res.slice(i * 3, i * 3 + 3).map((r: any) => r.result) as any[]; if (!f || !s || fee === undefined) return;
      // Stock feeds rest over weekends and holidays. The others never should.
      const at = Number(f[3]) * 1000; if (f[1] <= 0n || Date.now() - at > (m.kind === 'stock' ? 4 : 1) * DAY) return;
      const sq = BigInt(s) ** 2n, k = 10n ** BigInt(m.decimals + 2), pool = BigInt(m.token) < usdc ? (sq * k) >> 192n : (k << 192n) / sq;
      out.set(m.symbol, { feed: f[1], pool, feePpm: Number(fee), at });
    });
  }
  cache = { at: Date.now(), quotes: out }; return out;
}
const priceIn = (q: Map<string, Quote>) => (m: string) => q.get(m)?.feed;

// ------------------------------------------------------------------ past prices

/** The first block at or after a moment. Block times have changed over the years, so this measures instead of assuming. */
async function blockAt(ms: number): Promise<bigint> {
  const want = BigInt(Math.floor(ms / 1000)), get = async (n: bigint) => (await pub().getBlock({ blockNumber: n })).timestamp;
  let hi = await pub().getBlockNumber(), hiT = await get(hi), lo = hi - (hiT - want) * 6n - 1n, loT: bigint; if (lo < 1n) lo = 1n; loT = await get(lo);
  while (loT > want && lo > 1n) { hi = lo; hiT = loT; lo = lo - (loT - want) * 6n - 1n; if (lo < 1n) lo = 1n; loT = await get(lo); }
  for (let i = 0; i < 40 && hi - lo > 1n; i++) { let mid = lo + ((hi - lo) * (want - loT)) / (hiT - loT || 1n); if (i % 3 === 2 || mid <= lo || mid >= hi) mid = (lo + hi) / 2n; const t = await get(mid); if (t < want) { lo = mid; loT = t; } else { hi = mid; hiT = t; } }
  return hi;
}
/** Reads the price feeds as they stood at the end of each past day, newest first, for as long as it is given. Each day is read once and kept. */
export async function fillHistory(ms = 12_000): Promise<number> {
  if (local()) return 0;
  const d = await db(), until = Date.now() + ms, today = Date.parse(dayOf(Date.now())), have = new Set((await d.query("select to_char(day, 'YYYY-MM-DD') as day from market_blocks")).map((r) => r.day)); let n = 0;
  for (let i = 1; i <= BACK && Date.now() < until; i++) {
    const start = today - i * DAY, day = dayOf(start); if (have.has(day)) continue;
    const block = await blockAt(start + DAY), res = await pub().multicall({ allowFailure: true, blockNumber: block, contracts: MARKETS.map((m) => ({ address: m.feed, abi: feedAbi, functionName: 'latestRoundData' })) as any });
    const rows = MARKETS.flatMap((m, j) => { const r = (res[j] as any).result; return r && r[1] > 0n ? [[m.symbol, (r[1] as bigint).toString()]] : []; });
    if (!rows.length) throw new Error(`no feed answered at block ${block}`); // Our endpoint keeps no history. Better none than a hole.
    await d.tx(async (q) => { await q('insert into market_days (market, day, price) select m, $1::date, p from unnest($2::text[], $3::bigint[]) as t(m, p) on conflict do nothing', [day, rows.map((r) => r[0]), rows.map((r) => r[1])]); await q('insert into market_blocks (day, block) values ($1, $2) on conflict do nothing', [day, block]); });
    n++;
  }
  return n;
}
export async function history(market: string, days = BACK): Promise<{ day: string; price: bigint }[]> {
  const mine = local(); if (mine) return (mine[market] ?? []).slice(-days - 1, -1).map((p, i, all) => ({ day: dayOf(Date.now() - (all.length - i) * DAY), price: eight(p) }));
  return (await (await db()).query("select to_char(day, 'YYYY-MM-DD') as day, price from market_days where market = $1 order by day desc limit $2", [market, days])).reverse() as any;
}

// ------------------------------------------------------------------ desks

const limitsOf = (r: Row): DeskLimits => ({ perTrade: r.per_trade, daily: r.daily, slippageBps: r.slippage_bps, monthlyLossBps: r.monthly_loss_bps });
async function bookOf(q: Query, r: Row): Promise<Book> {
  const h = await q('select market, units, cost from trade_holdings where desk_id = $1', [r.id]);
  return { start: r.start_cash, cash: r.cash, tradedToday: r.traded_today, day: r.day, month: r.month, monthStart: r.month_start, holdings: new Map(h.map((x) => [x.market, { units: x.units, cost: x.cost }])) };
}
async function save(q: Query, id: string, b: Book) {
  await q('update trade_desks set cash = $2, traded_today = $3, day = $4, month = $5, month_start = $6 where id = $1', [id, b.cash, b.tradedToday, b.day, b.month, b.monthStart]);
  await q('delete from trade_holdings where desk_id = $1', [id]);
  for (const [m, h] of b.holdings) await q('insert into trade_holdings (desk_id, market, units, cost) values ($1,$2,$3,$4)', [id, m, h.units, h.cost]);
}

export interface NewDesk { agentId: string; plan: Plan; market?: string; cash: bigint; limits: DeskLimits }
export function checkDesk(n: Omit<NewDesk, 'agentId'>, offered = true) {
  if (n.plan !== 'agent' && !(n.market && marketOf(n.market))) throw new ApiError(400, 'unknown_market', 'Choose what it trades.');
  if (!offered && n.market && marketOf(n.market)!.kind === 'stock') throw new ApiError(451, 'stocks_not_offered', 'Tokenized stocks are not offered to people in the United States.');
  if (n.cash < 100_000_000n || n.cash > 1_000_000_000_000n) throw new ApiError(400, 'bad_cash', 'Practice with $100 to $1,000,000.');
  const l = n.limits; if (l.perTrade < 1_000_000n || l.perTrade > l.daily) throw new ApiError(400, 'bad_limits', 'One trade cannot be more than one day.');
  if (l.slippageBps < 10 || l.slippageBps > 1000) throw new ApiError(400, 'bad_limits', 'Set the price limit between 0.1% and 10%.');
  if (l.monthlyLossBps < 100 || l.monthlyLossBps > 10_000) throw new ApiError(400, 'bad_limits', 'Set the loss limit between 1% and 100%.');
}
export async function openDesk(account: string, n: NewDesk): Promise<string> {
  const d = await db(), id = newId('dsk'), b = newBook(n.cash, Date.now());
  await d.tx(async (q) => {
    const [a] = await q("select id from agents where id = $1 and account = $2 and status <> 'disabled' for update", [n.agentId, account]); if (!a) throw notFound('That agent');
    if ((await q('select 1 from trade_desks where agent_id = $1 and closed_at is null', [a.id])).length) throw new ApiError(409, 'has_desk', 'This agent is already practicing. Close that desk to start over.');
    await q('insert into trade_desks (id, agent_id, account, plan, market, start_cash, cash, per_trade, daily, slippage_bps, monthly_loss_bps, day, month, month_start) values ($1,$2,$3,$4,$5,$6,$6,$7,$8,$9,$10,$11,$12,$6)', [id, a.id, account, n.plan, n.plan === 'agent' ? null : marketOf(n.market!)!.symbol, n.cash, n.limits.perTrade, n.limits.daily, n.limits.slippageBps, n.limits.monthlyLossBps, b.day, b.month]);
    await q('insert into trade_values (desk_id, day, value) values ($1, current_date, $2) on conflict do nothing', [id, n.cash]);
  });
  await runPlans(id).catch((e) => console.error('first run:', e)); return id;
}
export async function changeDesk(account: string, id: string, c: { frozen?: boolean; public?: boolean; close?: boolean; limits?: DeskLimits }) {
  const d = await db(), [r] = await d.query('select * from trade_desks where id = $1 and account = $2 and closed_at is null', [id, account]); if (!r) throw notFound('That desk');
  const l = c.limits ?? limitsOf(r); if (c.limits) checkDesk({ plan: 'agent', cash: r.start_cash, limits: l });
  await d.query('update trade_desks set frozen = coalesce($2, frozen), public = coalesce($3, public), closed_at = case when $4 then now() end, per_trade = $5, daily = $6, slippage_bps = $7, monthly_loss_bps = $8 where id = $1', [id, c.frozen ?? null, c.public ?? null, !!c.close, l.perTrade, l.daily, l.slippageBps, l.monthlyLossBps]);
}

/** One trade, with the desk locked so two orders cannot both use the same room. */
async function place(q: Query, r: Row, o: Order, prices: Map<string, Quote>, by: 'agent' | 'plan') {
  const quote = prices.get(o.market); if (!quote) return { ok: false as const, code: 'no_price', message: `There is no recent price for ${o.market}.` };
  const b = await bookOf(q, r), value = () => equity(b, priceIn(prices)); roll(b, Date.now(), value);
  const t = trade(b, limitsOf(r), o, quote, value(), r.frozen); await save(q, r.id, b); if (!t.ok) return t;
  const id = newId('trd'), f = t.fill; await q('insert into trade_fills (id, desk_id, market, side, units, usd, price, gain, by) values ($1,$2,$3,$4,$5,$6,$7,$8,$9)', [id, r.id, f.market, f.side, f.units, f.usd, f.price, f.gain, by]);
  return { ok: true as const, id, fill: f };
}
export async function order(agent: Row, a: { market: string; side: 'buy' | 'sell'; usd?: bigint; units?: bigint }) {
  const m = marketOf(a.market); if (!m) throw new ApiError(400, 'unknown_market', `There is no market called "${a.market}".`);
  if ((a.usd === undefined) === (a.units === undefined)) throw new ApiError(400, 'invalid_request', 'Send either usd or units.');
  if (agent.held || agent.status !== 'active') throw new ApiError(403, 'agent_suspended', 'The owner has paused this agent.');
  const prices = await quotes(), d = await db();
  const t = await d.tx(async (q) => {
    const [r] = await q('select * from trade_desks where agent_id = $1 and closed_at is null for update', [agent.id]); if (!r) throw new ApiError(409, 'no_desk', 'The owner has not opened a practice desk for this agent.');
    if (r.plan !== 'agent') throw new ApiError(409, 'desk_has_plan', 'This desk follows a plan its owner chose, so the agent does not trade on it.');
    return place(q, r, { ...a, market: m.symbol }, prices, 'agent');
  });
  if (!t.ok) throw new ApiError(403, t.code, t.message);
  return { practice: true, id: t.id, market: t.fill.market, side: t.fill.side, units: t.fill.units, usd: t.fill.usd, price: t.fill.price, gain: t.fill.gain };
}

/** Ready-made plans act once a day, on yesterday's close and at today's live price. */
export async function runPlans(only?: string): Promise<number> {
  const d = await db(), due = await d.query("select id, market from trade_desks where closed_at is null and not frozen and plan <> 'agent' and (last_run is null or last_run < current_date) and ($1::text is null or id = $1) limit 200", [only ?? null]); if (!due.length) return 0;
  const prices = await quotes(), past = new Map<string, bigint[]>(); let n = 0;
  for (const x of due) {
    if (!past.has(x.market)) past.set(x.market, (await history(x.market, 30)).map((h) => h.price));
    const closes = past.get(x.market)!; if (!prices.get(x.market)) continue; // No fresh price. Try again later today.
    await d.tx(async (q) => {
      const [r] = await q('select t.*, a.held, a.status as agent_status from trade_desks t join agents a on a.id = t.agent_id where t.id = $1 and (last_run is null or last_run < current_date) for update of t', [x.id]); if (!r) return;
      await q('update trade_desks set last_run = current_date where id = $1', [r.id]); if (r.held || r.agent_status !== 'active') return;
      const b = await bookOf(q, r); roll(b, Date.now(), () => equity(b, priceIn(prices)));
      const o = decide(r.plan, r.market, closes.length ? closes : [prices.get(x.market)!.feed], b, limitsOf(r)); if (o && (await place(q, r, o, prices, 'plan')).ok) n++;
    });
  }
  return n;
}
/** What every desk is worth today, for its chart. */
export async function recordValues() {
  const d = await db(), desks = await d.query('select * from trade_desks where closed_at is null'); if (!desks.length) return 0;
  const p = await quotes(); for (const r of desks) { const b = await bookOf(d.query, r); if ([...b.holdings.keys()].every((m) => p.has(m))) await d.query('insert into trade_values (desk_id, day, value) values ($1, current_date, $2) on conflict (desk_id, day) do update set value = excluded.value', [r.id, equity(b, priceIn(p))]); }
  return desks.length;
}

// ------------------------------------------------------------------ what is shown

const SELECT = 'select t.*, a.name as agent_name from trade_desks t join agents a on a.id = t.agent_id';
async function view(r: Row, full: boolean) {
  const d = await db(), p = await quotes(), b = await bookOf(d.query, r); roll(b, Date.now(), () => equity(b, priceIn(p))); const value = equity(b, priceIn(p)), l = limitsOf(r);
  const base = { id: r.id, practice: true, agentId: r.agent_id, name: r.agent_name, plan: r.plan, planName: PLANS[r.plan as Plan].name, market: r.market, start: r.start_cash, cash: b.cash, value, returnBps: Number(((value - r.start_cash) * 10_000n) / r.start_cash), frozen: r.frozen, stopped: stopped(b, l, value), public: r.public, tradedToday: b.tradedToday, limits: l, createdAt: r.created_at };
  if (!full) return base;
  const [fills, values] = await Promise.all([d.query('select * from trade_fills where desk_id = $1 order by created_at desc, id limit 50', [r.id]), d.query("select to_char(day, 'YYYY-MM-DD') as day, value::text from trade_values where desk_id = $1 order by day limit 400", [r.id])]);
  return { ...base, holdings: [...b.holdings].map(([market, h]) => ({ market, units: h.units, cost: h.cost, value: p.has(market) ? worth(h.units, p.get(market)!.feed) : null })), fills: fills.map((f) => ({ id: f.id, market: f.market, side: f.side, units: f.units, usd: f.usd, price: f.price, gain: f.gain, at: f.created_at })), values: values.map((v) => [v.day, v.value]) };
}
export async function overviewOf(account: string, offered: boolean) {
  const p = await quotes(), rows = await (await db()).query(`${SELECT} where t.account = $1 and t.closed_at is null order by t.created_at`, [account]);
  return { markets: MARKETS.filter((m) => p.has(m.symbol) && (offered || m.kind !== 'stock')).map((m) => ({ symbol: m.symbol, name: m.name, kind: m.kind, price: p.get(m.symbol)!.feed })), desks: await Promise.all(rows.map((r) => view(r, false))) };
}
export async function deskOf(account: string, id: string) { const [r] = await (await db()).query(`${SELECT} where t.id = $1 and t.account = $2 and t.closed_at is null`, [id, account]); if (!r) throw notFound('That desk'); return view(r, true); }
export async function deskOfAgent(agentId: string) { const [r] = await (await db()).query(`${SELECT} where t.agent_id = $1 and t.closed_at is null`, [agentId]); if (!r) throw new ApiError(409, 'no_desk', 'The owner has not opened a practice desk for this agent.'); return view(r, true); }
/** Only desks their owner made public, and never whose they are. */
export async function publicDesk(id: string) { const [r] = await (await db()).query(`${SELECT} where t.id = $1 and t.public and t.closed_at is null`, [id]); if (!r) throw notFound('A public desk with this link'); const { agentId: _, ...v } = await view(r, true); return v; }

export async function test(n: Omit<NewDesk, 'agentId'>, offered: boolean) {
  checkDesk(n, offered); if (n.plan === 'agent') throw new ApiError(400, 'no_plan', 'Choose a plan to test. An agent\u2019s own trades cannot be replayed.');
  const m = marketOf(n.market!)!; let past = await history(m.symbol); if (past.length < LEAST_DAYS) { await fillHistory(20_000).catch((e) => console.error('history:', e.message)); past = await history(m.symbol); }
  if (past.length < LEAST_DAYS) throw new ApiError(409, 'little_history', `There are only ${past.length} days of prices for ${m.symbol} so far. A test needs ${LEAST_DAYS}.`);
  return backtest(n.plan, m.symbol, past, n.cash, n.limits, (await quotes()).get(m.symbol)?.feePpm ?? 3000);
}
