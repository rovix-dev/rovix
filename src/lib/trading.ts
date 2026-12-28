import type { Address } from 'viem';
import { STOCKS } from './network';

/**
 * The rules of a trading desk. Pure, so a backtest, practice with live prices and the tests
 * all run this same code. Dollars have six decimals, units and prices have eight.
 */
export interface Market { symbol: string; name: string; kind: 'crypto' | 'stock'; token: Address; decimals: number; pool: Address; feed: Address }
/** Price feeds and pools read from Base on 27 December 2026. Always the same ones Rovix Settle uses for stocks. */
export const MARKETS: Market[] = [
  { symbol: 'ETH', name: 'Ether', kind: 'crypto', token: '0x4200000000000000000000000000000000000006', decimals: 18, pool: '0xd0b53D9277642d899DF5C87A3966A349A798F224', feed: '0x71041dddad3595F9CEd3DcCFBe3D1F4b0a16Bb70' },
  { symbol: 'cbBTC', name: 'Bitcoin', kind: 'crypto', token: '0xcbB7C0000aB88B473b1f5aFd9ef808440eed33Bf', decimals: 8, pool: '0x4e962bb3889bf030368f56810a9c96b83cb3e778', feed: '0x07DA0E54543a844a80ABE69c8A12F22B3aA59f9D' },
  ...STOCKS.map((s) => ({ symbol: s.symbol, name: s.name, kind: 'stock' as const, token: s.token, decimals: 8, pool: s.pool, feed: s.feed })),
];
export const marketOf = (symbol: string) => MARKETS.find((m) => m.symbol.toLowerCase() === symbol.toLowerCase());

export type Side = 'buy' | 'sell';
export type Plan = 'agent' | 'steady' | 'dips' | 'trend';
export const PLANS: Record<Plan, { name: string; what: string }> = {
  agent: { name: 'Your agent decides', what: 'It trades through the API or MCP, inside your limits.' },
  steady: { name: 'A little every day', what: 'Buys the same small amount each day.' },
  dips: { name: 'Buy the dips', what: 'Buys after an 8% fall from the 20-day high. Sells 8% above what it paid.' },
  trend: { name: 'Follow the trend', what: 'Holds while the price is above its 20-day average, and sells when it drops below.' },
};
export interface DeskLimits { perTrade: bigint; daily: bigint; slippageBps: number; monthlyLossBps: number }
export interface Holding { units: bigint; cost: bigint }
export interface Book { start: bigint; cash: bigint; holdings: Map<string, Holding>; tradedToday: bigint; day: string; month: string; monthStart: bigint }
/** What it would really trade at: the pool's own price, its fee, and the feed to check it against. */
export interface Quote { feed: bigint; pool: bigint; feePpm: number }
export interface Order { market: string; side: Side; usd?: bigint; units?: bigint }
export interface Fill { market: string; side: Side; units: bigint; usd: bigint; price: bigint; gain: bigint | null }
export type Refusal = { code: string; message: string };

export const worth = (units: bigint, price: bigint) => (units * price) / 10_000_000_000n;
export const dayOf = (t: number) => new Date(t).toISOString().slice(0, 10);
export const newBook = (start: bigint, at: number): Book => ({ start, cash: start, holdings: new Map(), tradedToday: 0n, day: dayOf(at), month: dayOf(at).slice(0, 7), monthStart: start });
export function equity(b: Book, price: (market: string) => bigint | undefined): bigint { let v = b.cash; for (const [m, h] of b.holdings) v += worth(h.units, price(m) ?? 0n); return v; }
/** A new day clears the daily total. A new month starts the loss stop again from today's value. */
export function roll(b: Book, at: number, value: () => bigint) { const d = dayOf(at); if (d !== b.day) { b.day = d; b.tradedToday = 0n; } if (d.slice(0, 7) !== b.month) { b.month = d.slice(0, 7); b.monthStart = value(); } }
export const stopped = (b: Book, l: DeskLimits, value: bigint) => value * 10_000n <= b.monthStart * BigInt(10_000 - l.monthlyLossBps);

const no = (code: string, message: string): { ok: false } & Refusal => ({ ok: false, code, message });
/** Every rule, then the trade. Changes the book only when it goes through. */
export function trade(b: Book, l: DeskLimits, o: Order, q: Quote, value: bigint, frozen = false): { ok: true; fill: Fill } | ({ ok: false } & Refusal) {
  if (frozen) return no('desk_frozen', 'The owner has frozen this desk.');
  const buy = o.side === 'buy', fee = BigInt(q.feePpm), price = buy ? (q.pool * (1_000_000n + fee)) / 1_000_000n : (q.pool * (1_000_000n - fee)) / 1_000_000n, held = b.holdings.get(o.market) ?? { units: 0n, cost: 0n };
  if (price <= 0n || q.feed <= 0n) return no('no_price', 'There is no price for this right now.');
  if (buy && stopped(b, l, value)) return no('loss_stop', 'This month\u2019s loss limit is reached. It can sell, but not buy, until next month.');
  const units = o.units ?? ((o.usd ?? 0n) * 10_000_000_000n) / price, usd = o.usd && buy ? o.usd : worth(units, price);
  if (units <= 0n || usd < 1_000_000n) return no('too_small', 'The smallest trade is $1.');
  if (usd > l.perTrade) return no('over_trade_limit', 'That is more than one trade may be.');
  if (b.tradedToday + usd > l.daily) return no('over_daily_limit', 'That would go over what may be traded in a day.');
  // Worse than the feed by more than the owner allows. Being better than it is no reason to stop.
  if (buy ? price * 10_000n > q.feed * BigInt(10_000 + l.slippageBps) : price * 10_000n < q.feed * BigInt(10_000 - l.slippageBps)) return no('price_too_far', 'The pool\u2019s price is too far from the market\u2019s right now.');
  if (buy && usd > b.cash) return no('not_enough_cash', 'There is not enough cash on this desk.');
  if (!buy && units > held.units) return no('not_enough_units', 'It does not hold that much.');
  let gain: bigint | null = null;
  if (buy) { b.cash -= usd; b.holdings.set(o.market, { units: held.units + units, cost: held.cost + usd }); }
  else { const cost = (held.cost * units) / held.units, left = { units: held.units - units, cost: held.cost - cost }; gain = usd - cost; b.cash += usd; if (left.units > 0n) b.holdings.set(o.market, left); else b.holdings.delete(o.market); }
  b.tradedToday += usd;
  return { ok: true, fill: { market: o.market, side: o.side, units, usd, price, gain } };
}

const small = (...v: bigint[]) => v.reduce((a, b) => (a < b ? a : b));
/** What a ready-made plan wants to do today, given the closes before it. Null means nothing. */
export function decide(plan: Plan, market: string, closes: bigint[], b: Book, l: DeskLimits): Order | null {
  const p = closes.at(-1); if (!p || plan === 'agent') return null;
  const h = b.holdings.get(market), room = small(l.perTrade, l.daily > b.tradedToday ? l.daily - b.tradedToday : 0n), buy = (usd: bigint): Order | null => { const n = small(usd, room, b.cash); return n >= 1_000_000n ? { market, side: 'buy', usd: n } : null; };
  const sell = (): Order | null => { if (!h) return null; const all = worth(h.units, p); return { market, side: 'sell', units: all > (room * 98n) / 100n ? (h.units * room * 98n) / (all * 100n) : h.units }; };
  // A share of what the desk started with, and never under the smallest trade there is.
  const part = (n: bigint) => (b.start / n > 1_000_000n ? b.start / n : 1_000_000n);
  if (plan === 'steady') return buy(part(100n));
  if (closes.length < 20) return null;
  const last = closes.slice(-20);
  if (plan === 'dips') { const high = last.reduce((a, x) => (x > a ? x : a)); if (h && worth(h.units, p) * 100n >= h.cost * 108n) return sell(); return p * 100n <= high * 92n ? buy(part(10n)) : null; }
  const avg = last.reduce((a, x) => a + x, 0n) / 20n; return p > avg ? buy(part(4n)) : sell();
}

export interface Backtest { days: number; from: string; to: string; end: bigint; returnBps: number; holdBps: number; worstBps: number; trades: number; refused: number; values: [day: string, value: string][] }
const bps = (now: bigint, then: bigint) => Number(((now - then) * 10_000n) / then);
/** Runs a plan over past daily closes, under the same limits, paying the same kind of fee. It decides on one day's close and trades at the next, so it never sees the future. */
export function backtest(plan: Plan, market: string, history: { day: string; price: bigint }[], start: bigint, l: DeskLimits, feePpm: number): Backtest {
  const at = (d: string) => Date.parse(`${d}T00:00:00Z`), b = newBook(start, at(history[0].day)), values: [string, string][] = []; let peak = start, worst = 0, trades = 0, refused = 0;
  for (let i = 0; i < history.length; i++) {
    const { day, price } = history[i], value = () => equity(b, () => price); roll(b, at(day), value);
    const o = i ? decide(plan, market, history.slice(Math.max(0, i - 30), i).map((x) => x.price), b, l) : null;
    if (o) { const r = trade(b, l, o, { feed: price, pool: price, feePpm }, value()); if (r.ok) trades++; else refused++; }
    const v = value(); if (v > peak) peak = v; worst = Math.min(worst, bps(v, peak)); values.push([day, v.toString()]);
  }
  const first = history[0], last = history.at(-1)!, end = equity(b, () => last.price);
  return { days: history.length, from: first.day, to: last.day, end, returnBps: bps(end, start), holdBps: bps(last.price, first.price), worstBps: worst, trades, refused, values };
}
