import { getAddress, parseAbi, type Hex } from 'viem';
import { MARKETS, PLANS, backtest, dayOf, decide, equity, marketOf, newBook, roll, stopped, trade, worth, type Book, type DeskLimits, type Order, type Plan, type Quote } from '@/lib/trading';
import { db, newId, type Query, type Row } from './db';
import { env } from './env';
import { ApiError, notFound } from './errors';
import { lower, pub } from './chain';
import { deskState, desksOnChain, fromEight, listed, listedAs, mostPerDesk, openedBy, recordOwnerSale, type DeskState, type SignedTrade } from './desks';
import { sendTrades } from './payments';
import { ownerMayUseStocks } from './stocks';

/**
 * Trading desks. Each belongs to one agent and keeps to the limits its owner set. A practice
 * desk has pretend money and trades at the price and fee of the real pool on Base, in our
 * database only. A real one is a contract on Base (see desks.ts), and here only its name,
 * plan and history are kept.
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
    if ((await q('select 1 from trade_desks where agent_id = $1 and closed_at is null', [a.id])).length) throw new ApiError(409, 'has_desk', 'This agent already has a desk. Close it to start over.');
    await q('insert into trade_desks (id, agent_id, account, plan, market, start_cash, cash, per_trade, daily, slippage_bps, monthly_loss_bps, day, month, month_start) values ($1,$2,$3,$4,$5,$6,$6,$7,$8,$9,$10,$11,$12,$6)', [id, a.id, account, n.plan, n.plan === 'agent' ? null : marketOf(n.market!)!.symbol, n.cash, n.limits.perTrade, n.limits.daily, n.limits.slippageBps, n.limits.monthlyLossBps, b.day, b.month]);
    await q('insert into trade_values (desk_id, day, value) values ($1, current_date, $2) on conflict do nothing', [id, n.cash]);
  });
  await runPlans(id).catch((e) => console.error('first run:', e)); return id;
}
/** Links a desk the owner just opened on Base with their own wallet. */
export async function linkDesk(account: Row, n: { agentId: string; plan: Plan; market?: string; txHash: Hex }, offered: boolean): Promise<string> {
  const d = await db(), o = await openedBy(n.txHash), [a] = await d.query('select * from agents where id = $1 and account = $2', [n.agentId, account.address]); if (!a) throw notFound('That agent');
  if (lower(o.owner) !== lower(account.owner) || lower(o.signer) !== lower(a.signer)) throw new ApiError(409, 'not_this_agent', 'That transaction did not open a desk for this agent from your wallet.');
  if (n.plan !== 'agent') checkDesk({ plan: n.plan, market: n.market, cash: 100_000_000n, limits: { perTrade: 1_000_000n, daily: 1_000_000n, slippageBps: 100, monthlyLossBps: 1000 } }, offered);
  const id = await adopt(a, o.desk, n.plan, n.plan === 'agent' ? null : marketOf(n.market!)!.symbol, offered); await runPlans(id).catch((e) => console.error('first run:', e)); return id;
}
async function adopt(a: Row, address: string, plan: Plan, market: string | null, stocks: boolean): Promise<string> {
  const d = await db(), s = await deskState(address), id = newId('dsk'), day = dayOf(Date.now());
  return d.tx(async (q) => {
    await q('select id from agents where id = $1 for update', [a.id]); const [have] = await q('select id from trade_desks where address = $1', [lower(address)]); if (have) return have.id;
    await q('update trade_desks set closed_at = now() where agent_id = $1 and closed_at is null and not real', [a.id]); // Real money takes the place of practice.
    if ((await q('select 1 from trade_desks where agent_id = $1 and closed_at is null', [a.id])).length) throw new ApiError(409, 'has_desk', 'This agent already has a desk with real money.');
    await q("insert into trade_desks (id, agent_id, account, plan, market, start_cash, cash, per_trade, daily, slippage_bps, monthly_loss_bps, day, month, month_start, real, address, stocks) values ($1,$2,$3,$4,$5,$6,0,$7,$8,$9,$10,$11,$12,$6,true,$13,$14)", [id, a.id, a.account, plan, market, s.putIn, s.limits.perTrade, s.limits.daily, s.limits.slippageBps, s.limits.monthlyLossBps, day, day.slice(0, 7), lower(address), stocks]);
    await q('insert into trade_values (desk_id, day, value) values ($1, current_date, 0) on conflict do nothing', [id]); return id;
  });
}
/** Finds desks this owner has on Base that never made it here, such as when the page was closed too soon. Their money must never be out of sight. */
async function findLost(account: string, offered: boolean) {
  const d = await db(), [acct] = await d.query('select owner from accounts where address = $1', [account]), all = await desksOnChain(acct.owner); if (!all.length) return;
  const have = new Set((await d.query('select address from trade_desks where address = any($1)', [all.map(lower)])).map((r) => r.address));
  for (const x of all) if (!have.has(lower(x))) { const s = await deskState(x), [a] = await d.query('select * from agents where account = $1 and signer = $2', [account, lower(s.signer)]); if (a && s.equity > 0n) await adopt(a, x, 'agent', null, offered).catch((e) => console.error('desk', x, e.message)); }
}

export async function soldByOwner(account: string, id: string, txHash: Hex) {
  const d = await db(), [r] = await d.query('select * from trade_desks where id = $1 and account = $2 and real', [id, account]); if (!r) throw notFound('That desk'); await d.tx((q) => recordOwnerSale(q, r, txHash));
}
export async function changeDesk(account: string, id: string, c: { frozen?: boolean; public?: boolean; close?: boolean; limits?: DeskLimits }) {
  const d = await db(), [r] = await d.query('select * from trade_desks where id = $1 and account = $2 and closed_at is null', [id, account]); if (!r) throw notFound('That desk');
  if (r.real && c.limits) throw new ApiError(409, 'on_chain', 'The limits of a real desk are changed from your wallet.');
  if (r.real && c.close) { const s = await deskState(r.address); if (s.equity >= 10_000n) throw new ApiError(409, 'desk_has_money', 'Take the money out first.'); }
  const l = c.limits ?? limitsOf(r); if (c.limits) checkDesk({ plan: 'agent', cash: 100_000_000n, limits: l });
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
interface Ask { market: string; side: 'buy' | 'sell'; usd?: bigint; units?: bigint }
async function deskFor(agent: Row, a: Ask) {
  const m = marketOf(a.market); if (!m) throw new ApiError(400, 'unknown_market', `There is no market called "${a.market}".`);
  if ((a.usd === undefined) === (a.units === undefined)) throw new ApiError(400, 'invalid_request', 'Send either usd or units.');
  if (agent.held || agent.status !== 'active') throw new ApiError(403, 'agent_suspended', 'The owner has paused this agent.');
  const [r] = await (await db()).query('select * from trade_desks where agent_id = $1 and closed_at is null', [agent.id]); if (!r) throw new ApiError(409, 'no_desk', 'The owner has not opened a desk for this agent.');
  if (r.plan !== 'agent') throw new ApiError(409, 'desk_has_plan', 'This desk follows a plan its owner chose, so the agent does not trade on it.');
  if (r.frozen) throw new ApiError(403, 'desk_frozen', 'The owner has frozen this desk.');
  if (r.real && !r.stocks && m.kind === 'stock') throw new ApiError(451, 'stocks_not_offered', 'Tokenized stocks are not offered where this desk was opened.');
  // Selling is always allowed, so nobody is left holding something they may not trade.
  if (r.real && m.kind === 'stock' && a.side === 'buy') await ownerMayUseStocks(agent.account);
  return { r, m };
}
/** Works out the exact trade to sign: what goes in, and the least that may come out. Half a percent under what the pool offers now, so nobody can take more than that from it on the way. */
async function draft(o: Ask, symbol: string, s: DeskState): Promise<SignedTrade> {
  const m = await listedAs(symbol), p = (await quotes()).get(symbol); if (!m || !p) throw new ApiError(409, 'no_price', `There is no recent price for ${symbol}.`);
  const buy = o.side === 'buy', fee = BigInt(p.feePpm), price = buy ? (p.pool * (1_000_000n + fee)) / 1_000_000n : (p.pool * (1_000_000n - fee)) / 1_000_000n, h = s.holdings.find((x) => x.market.symbol === symbol), least = (v: bigint) => (v * 995n) / 1000n;
  if (buy) { const usd = o.usd ?? worth(o.units!, price); return { market: m.token, buy, amount: usd, minOut: fromEight(m, least((usd * 10_000_000_000n) / price)), nonce: nonce(), deadline: soon() }; }
  const units = o.units ?? (o.usd! * 10_000_000_000n) / price; if (!h) throw new ApiError(403, 'not_enough', 'It does not hold that much.');
  // Selling all of it sells the last fraction too.
  return { market: m.token, buy, amount: units === h.units ? h.raw : fromEight(m, units), minOut: least(worth(units, price)), nonce: nonce(), deadline: soon() };
}
const nonce = () => BigInt(`0x${[...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, '0')).join('')}`), soon = () => BigInt(Math.floor(Date.now() / 1000) + 150), text = (t: SignedTrade) => ({ market: t.market, buy: t.buy, amount: t.amount.toString(), minOut: t.minOut.toString(), nonce: t.nonce.toString(), deadline: t.deadline.toString() });

/** What an agent has to sign before it trades. On a practice desk, nothing. */
export async function quoteOrder(agent: Row, a: Ask) {
  const { r, m } = await deskFor(agent, a); if (!r.real) return { practice: true, sign: null };
  return { practice: false, sign: { chainId: env().network.id, desk: getAddress(r.address), trade: text(await draft(a, m.symbol, await deskState(r.address))) } };
}
/** Queue a real trade, send it, and wait for what Base says happened. */
/** We pay the network fee of every trade, so there is an end to how many a day. */
const TRADES_A_DAY = 100;
async function placeReal(r: Row, symbol: string, t: SignedTrade, signature: Hex, by: 'agent' | 'plan') {
  const d = await db(), id = newId('trd'), [{ n }] = await d.query("select count(*)::int as n from trade_fills f join trade_desks t on t.id = f.desk_id where t.account = $1 and f.payload is not null and f.created_at > now() - interval '1 day'", [r.account]);
  if (n >= TRADES_A_DAY) throw new ApiError(429, 'too_many_trades', `Rovix sends up to ${TRADES_A_DAY} trades a day for one account. Try again tomorrow, or trade less often.`);
  await d.query("insert into trade_fills (id, desk_id, market, side, units, usd, price, by, status, payload) values ($1,$2,$3,$4,0,0,0,$5,'waiting',$6)", [id, r.id, symbol, t.buy ? 'buy' : 'sell', by, JSON.stringify({ ...text(t), signature })]);
  for (const until = Date.now() + 40_000; ; ) {
    await sendTrades(); const [f] = await d.query('select * from trade_fills where id = $1', [id]);
    if (f.status === 'done' || f.status === 'failed' || Date.now() > until) return f; await new Promise((ok) => setTimeout(ok, env().network.id === 31337 ? 60 : 600));
  }
}
export async function order(agent: Row, a: Ask & { signed?: SignedTrade; signature?: Hex }) {
  const { r: desk, m } = await deskFor(agent, a);
  if (desk.real) {
    if (!a.signed || !a.signature) throw new ApiError(400, 'signature_needed', 'This desk holds real money, so the agent has to sign each trade. Update the Rovix SDK or MCP server.');
    if (lower(a.signed.market) !== lower((await listedAs(m.symbol))!.token) || a.signed.buy !== (a.side === 'buy')) throw new ApiError(400, 'signature_mismatch', 'What was signed is not what was asked for.');
    const f = await placeReal(desk, m.symbol, a.signed, a.signature, 'agent'); if (f.status === 'failed') throw new ApiError(403, f.failure_code, f.failure);
    if (f.status !== 'done') throw new ApiError(504, 'still_trading', 'Base has not confirmed this yet. Look at the desk before you trade again.', { id: f.id });
    return { practice: false, id: f.id, market: f.market, side: f.side, units: f.units, usd: f.usd, price: f.price, gain: f.gain, txHash: f.tx_hash };
  }
  const prices = await quotes(), d = await db();
  const t = await d.tx(async (q) => { const [r] = await q('select * from trade_desks where id = $1 and closed_at is null for update', [desk.id]); if (!r) throw new ApiError(409, 'no_desk', 'This desk was just closed.'); return place(q, r, { market: m.symbol, side: a.side, usd: a.usd, units: a.units }, prices, 'agent'); });
  if (!t.ok) throw new ApiError(403, t.code, t.message);
  return { practice: true, id: t.id, market: t.fill.market, side: t.fill.side, units: t.fill.units, usd: t.fill.usd, price: t.fill.price, gain: t.fill.gain, txHash: null };
}

/** Ready-made plans act once a day, on yesterday's close and at today's live price. */
export async function runPlans(only?: string): Promise<number> {
  const d = await db(), due = await d.query("select id, market, real from trade_desks where closed_at is null and not frozen and plan <> 'agent' and (last_run is null or last_run < current_date) and ($1::text is null or id = $1) limit 200", [only ?? null]); if (!due.length) return 0;
  const prices = await quotes(), past = new Map<string, bigint[]>(); let n = 0;
  // Real trades wait for Base. What does not fit in this run is done by the next one.
  const until = Date.now() + 30_000;
  for (const x of due) {
    if (Date.now() > until) break;
    if (!past.has(x.market)) past.set(x.market, (await history(x.market, 30)).map((h) => h.price));
    const closes = past.get(x.market)!; if (!prices.get(x.market)) continue; // No fresh price. Try again later today.
    if (x.real) { if (await runReal(x.id, closes.length ? closes : [prices.get(x.market)!.feed]).catch((e) => { console.error('plan on', x.id, e.message); return false; })) n++; continue; }
    await d.tx(async (q) => {
      const [r] = await q('select t.*, a.held, a.status as agent_status from trade_desks t join agents a on a.id = t.agent_id where t.id = $1 and (last_run is null or last_run < current_date) for update of t', [x.id]); if (!r) return;
      await q('update trade_desks set last_run = current_date where id = $1', [r.id]); if (r.held || r.agent_status !== 'active') return;
      const b = await bookOf(q, r); roll(b, Date.now(), () => equity(b, priceIn(prices)));
      const o = decide(r.plan, r.market, closes.length ? closes : [prices.get(x.market)!.feed], b, limitsOf(r)); if (o && (await place(q, r, o, prices, 'plan')).ok) n++;
    });
  }
  return n;
}
/** One day of a plan with real money. The day is marked first, so a crash halfway can miss a day but never trade it twice. */
async function runReal(id: string, closes: bigint[]): Promise<boolean> {
  const d = await db(), [r] = await d.query("update trade_desks t set last_run = current_date from agents a where t.id = $1 and a.id = t.agent_id and not a.held and a.status = 'active' and (last_run is null or last_run < current_date) returning t.*", [id]); if (!r) return false;
  const s = await deskState(r.address), costs = new Map((await d.query('select market, cost from trade_holdings where desk_id = $1', [id])).map((h) => [h.market, h.cost as bigint])), now = dayOf(Date.now()); if (s.frozen) return false;
  const b: Book = { start: s.putIn, cash: s.cash, tradedToday: s.tradedToday, day: now, month: now.slice(0, 7), monthStart: s.monthStart, holdings: new Map(s.holdings.map((h) => [h.market.symbol, { units: h.units, cost: costs.get(h.market.symbol) ?? h.worth }])) };
  const o = decide(r.plan, r.market, closes, b, s.limits); if (!o) return false; if (o.side === 'buy' && marketOf(r.market)!.kind === 'stock' && !(await ownerMayUseStocks(r.account).then(() => true, () => false))) return false; if (o.side === 'buy' && s.equity * 10_000n <= s.monthStart * BigInt(10_000 - s.limits.monthlyLossBps)) return false;
  return (await placeReal(r, r.market, await draft(o, r.market, s), '0x', 'plan')).status === 'done';
}
/** What every desk is worth today, for its chart. With real money it is what was made or lost, so adding money does not look like winning. */
export async function recordValues() {
  const d = await db(), desks = await d.query('select * from trade_desks where closed_at is null'); if (!desks.length) return 0;
  const p = await quotes(); for (const r of desks) { if (r.real) { await deskState(r.address).then((s) => d.query('insert into trade_values (desk_id, day, value) values ($1, current_date, $2) on conflict (desk_id, day) do update set value = excluded.value', [r.id, s.equity + s.takenOut - s.putIn])).catch((e) => console.error('desk', r.id, e.message)); continue; } const b = await bookOf(d.query, r); if ([...b.holdings.keys()].every((m) => p.has(m))) await d.query('insert into trade_values (desk_id, day, value) values ($1, current_date, $2) on conflict (desk_id, day) do update set value = excluded.value', [r.id, equity(b, priceIn(p))]); }
  return desks.length;
}

// ------------------------------------------------------------------ what is shown

const SELECT = 'select t.*, a.name as agent_name, a.signer as agent_signer from trade_desks t join agents a on a.id = t.agent_id';
const history50 = async (id: string) => { const d = await db(), [fills, values] = await Promise.all([d.query("select * from trade_fills where desk_id = $1 and status = 'done' order by created_at desc, id limit 50", [id]), d.query("select to_char(day, 'YYYY-MM-DD') as day, value::text from trade_values where desk_id = $1 order by day limit 400", [id])]);
  return { fills: fills.map((f) => ({ id: f.id, market: f.market, side: f.side, units: f.units, usd: f.usd, price: f.price, gain: f.gain, txHash: f.tx_hash, at: f.created_at })), values: values.map((v) => [v.day, v.value]) }; };
async function realView(r: Row, full: boolean) {
  const s = await deskState(r.address), made = s.equity + s.takenOut - s.putIn, costs = new Map((await (await db()).query('select market, units, cost from trade_holdings where desk_id = $1', [r.id])).map((h) => [h.market, h as { units: bigint; cost: bigint }]));
  // Some may have been sold or taken out without this page. What is left cost its share.
  const paid = (m: string, units: bigint) => { const c = costs.get(m); return !c || units > c.units ? null : (c.cost * units) / c.units; };
  // The least to accept for all of it: half a percent under what the pool pays now, after its fee. Selling for less than that means someone got in between.
  const now = full ? await quotes() : null, least = (h: { market: { symbol: string }; units: bigint; worth: bigint }) => { const p = now?.get(h.market.symbol); return p && h.worth >= 10_000n ? (worth(h.units, (p.pool * (1_000_000n - BigInt(p.feePpm))) / 1_000_000n) * 995n) / 1000n : 0n; };
  const base = { id: r.id, practice: false, agentId: r.agent_id, name: r.agent_name, address: getAddress(r.address), plan: r.plan, planName: PLANS[r.plan as Plan].name, market: r.market, start: s.putIn, cash: s.cash, value: s.equity, made, returnBps: s.putIn ? Number((made * 10_000n) / s.putIn) : 0, frozen: r.frozen || s.frozen, frozenOnBase: s.frozen, stopped: s.equity * 10_000n <= s.monthStart * BigInt(10_000 - s.limits.monthlyLossBps) && s.monthStart > 0n, public: r.public, tradedToday: s.tradedToday, limits: s.limits, stocks: r.stocks,
    // A new setup gives the agent a new key, and the desk only knows the old one.
    wrongKey: r.plan === 'agent' && lower(s.signer) !== r.agent_signer, signer: getAddress(r.agent_signer), createdAt: r.created_at };
  return full ? { ...base, holdings: s.holdings.map((h) => ({ market: h.market.symbol, token: h.market.token, raw: h.raw, units: h.units, cost: paid(h.market.symbol, h.units), value: h.worth, least: least(h) })), ...(await history50(r.id)) } : base;
}
async function view(r: Row, full: boolean) {
  if (r.real) return realView(r, full);
  const d = await db(), p = await quotes(), b = await bookOf(d.query, r); roll(b, Date.now(), () => equity(b, priceIn(p))); const value = equity(b, priceIn(p)), l = limitsOf(r);
  const base = { id: r.id, practice: true, agentId: r.agent_id, name: r.agent_name, plan: r.plan, planName: PLANS[r.plan as Plan].name, market: r.market, start: r.start_cash, cash: b.cash, value, made: value - r.start_cash, returnBps: Number(((value - r.start_cash) * 10_000n) / r.start_cash), frozen: r.frozen, stopped: stopped(b, l, value), public: r.public, tradedToday: b.tradedToday, limits: l, createdAt: r.created_at };
  if (!full) return base;
  return { ...base, holdings: [...b.holdings].map(([market, h]) => ({ market, units: h.units, cost: h.cost, value: p.has(market) ? worth(h.units, p.get(market)!.feed) : null })), ...(await history50(r.id)) };
}
export async function overviewOf(account: string, offered: boolean) {
  if (env().trade) await findLost(account, offered).catch((e) => console.error('looking for desks:', e.message));
  const p = await quotes(), rows = await (await db()).query(`${SELECT} where t.account = $1 and t.closed_at is null order by t.created_at`, [account]);
  return { markets: MARKETS.filter((m) => p.has(m.symbol) && (offered || m.kind !== 'stock')).map((m) => ({ symbol: m.symbol, name: m.name, kind: m.kind, price: p.get(m.symbol)!.feed })), real: env().trade ? { contract: env().trade!.address, most: await mostPerDesk() } : null, desks: await Promise.all(rows.map((r) => view(r, false))) };
}
export async function deskOf(account: string, id: string) { const [r] = await (await db()).query(`${SELECT} where t.id = $1 and t.account = $2 and t.closed_at is null`, [id, account]); if (!r) throw notFound('That desk'); return view(r, true); }
export async function deskOfAgent(agentId: string) { const [r] = await (await db()).query(`${SELECT} where t.agent_id = $1 and t.closed_at is null`, [agentId]); if (!r) throw new ApiError(409, 'no_desk', 'The owner has not opened a practice desk for this agent.'); return view(r, true); }
/** Only desks their owner made public, and never whose they are. */
export async function publicDesk(id: string) { const [r] = await (await db()).query(`${SELECT} where t.id = $1 and t.public and t.closed_at is null`, [id]); if (!r) throw notFound('A public desk with this link'); const { agentId: _, address: _a, signer: _s, wrongKey: _w, fills, ...v } = (await view(r, true)) as any; return { ...v, fills: fills.map(({ txHash: _t, ...f }: any) => f) }; }

export async function test(n: Omit<NewDesk, 'agentId'>, offered: boolean) {
  checkDesk(n, offered); if (n.plan === 'agent') throw new ApiError(400, 'no_plan', 'Choose a plan to test. An agent\u2019s own trades cannot be replayed.');
  const m = marketOf(n.market!)!; let past = await history(m.symbol); if (past.length < LEAST_DAYS) { await fillHistory(20_000).catch((e) => console.error('history:', e.message)); past = await history(m.symbol); }
  if (past.length < LEAST_DAYS) throw new ApiError(409, 'little_history', `There are only ${past.length} days of prices for ${m.symbol} so far. A test needs ${LEAST_DAYS}.`);
  return backtest(n.plan, m.symbol, past, n.cash, n.limits, (await quotes()).get(m.symbol)?.feePpm ?? 3000);
}
