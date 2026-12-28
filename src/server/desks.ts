import { decodeErrorResult, encodeFunctionData, getAddress, parseEventLogs, type Address, type Hex } from 'viem';
import { RovixDeskAbi, RovixTradeAbi } from '@contracts/abi';
import { MARKETS, type DeskLimits, type Market } from '@/lib/trading';
import { newId, type Query, type Row } from './db';
import { env } from './env';
import { ApiError } from './errors';
import { deployTrade, lower, operator, pub } from './chain';

/**
 * Desks with real money. Each is a contract of its own on Base that only its owner can take
 * money out of. The chain is the record: balances and limits are read from it every time, and a
 * trade is written down only from the receipt of the transaction that made it.
 */
export interface DeskState { owner: Address; signer: Address; frozen: boolean; plans: boolean; limits: DeskLimits; cash: bigint; equity: bigint; tradedToday: bigint; monthStart: bigint; putIn: bigint; takenOut: bigint; holdings: { market: Market; units: bigint; raw: bigint; worth: bigint }[] }
export interface SignedTrade { market: Address; buy: boolean; amount: bigint; minOut: bigint; nonce: bigint; deadline: bigint }

/** A test chain has its own tokens, so there the listing comes from the contract and takes our names in order. */
let known: Map<string, Market> | undefined;
export const forgetDesks = () => { known = undefined; };
export async function listed(): Promise<Map<string, Market>> {
  if (known) return known;
  if (env().network.id === 8453) return (known = new Map(MARKETS.map((m) => [lower(m.token), m])));
  const markets = await pub().readContract({ address: env().trade!.address, abi: RovixTradeAbi, functionName: 'markets' }), { RovixMarketsAbi } = await import('@contracts/abi'), tokens = await pub().readContract({ address: markets, abi: RovixMarketsAbi, functionName: 'tokens' });
  return (known = new Map(tokens.map((t) => [lower(t), { ...MARKETS.find((m) => m.symbol === 'NVDAc')!, token: t }])));
}
export const listedAs = async (symbol: string) => [...(await listed()).values()].find((m) => m.symbol === symbol);
/** Everything in Rovix counts units with eight decimals. Only ETH has more. */
export const toEight = (m: Market, raw: bigint) => raw / 10n ** BigInt(m.decimals - 8);
export const fromEight = (m: Market, units: bigint) => units * 10n ** BigInt(m.decimals - 8);

export async function deskState(address: string): Promise<DeskState> {
  const s = await pub().readContract({ address: getAddress(address), abi: RovixDeskAbi, functionName: 'state' }), by = await listed();
  return { owner: s.owner, signer: s.signer, frozen: s.frozen, plans: s.plans, limits: { perTrade: s.limits.perTrade, daily: s.limits.daily, slippageBps: s.limits.slippageBps, monthlyLossBps: s.limits.monthlyLossBps }, cash: s.cash, equity: s.equity, tradedToday: s.tradedToday, monthStart: s.monthStart, putIn: s.putIn, takenOut: s.takenOut,
    holdings: s.holdings.flatMap((h) => { const market = by.get(lower(h.token)); return market ? [{ market, units: toEight(market, h.units), raw: h.units, worth: h.worth }] : []; }) };
}
export async function desksOnChain(owner: string): Promise<Address[]> {
  if (!env().trade) return []; await deployTrade();
  return [...(await pub().readContract({ address: env().trade!.address, abi: RovixTradeAbi, functionName: 'desksOf', args: [getAddress(owner)] }))];
}
/** Nothing when there is no cap. */
export const mostPerDesk = async () => { await deployTrade(); const most = await pub().readContract({ address: env().trade!.address, abi: RovixTradeAbi, functionName: 'mostPerDesk' }); return most >= 2n ** 128n ? null : most; };
/** The desk an owner's transaction opened, read from its receipt. */
export async function openedBy(txHash: Hex): Promise<{ owner: Address; desk: Address; signer: Address }> {
  const r = await pub().waitForTransactionReceipt({ hash: txHash, timeout: 30_000 }).catch(() => null); if (!r) throw new ApiError(504, 'not_confirmed', 'The network has not confirmed this yet. Your desk will show here once it does.');
  const e = parseEventLogs({ abi: RovixTradeAbi, eventName: 'DeskOpened', logs: r.logs.filter((l) => lower(l.address) === lower(env().trade!.address)) })[0]; if (r.status !== 'success' || !e) throw new ApiError(409, 'not_a_desk', 'That transaction did not open a desk.');
  return e.args;
}

const WHY: Record<string, [string, string]> = {
  OverTradeLimit: ['over_trade_limit', 'That is more than one trade may be.'], OverDailyLimit: ['over_daily_limit', 'That would go over what may be traded in a day.'], TooSmall: ['too_small', 'The smallest trade is $1.'],
  LossStop: ['loss_stop', 'This month\u2019s loss limit is reached. It can sell, but not buy, until the next one.'], PriceTooFar: ['price_too_far', 'The pool\u2019s price is too far from the market\u2019s right now.'], StalePrice: ['no_price', 'There is no recent price for this right now.'],
  NotEnough: ['not_enough', 'The desk does not have that much.'], DeskFrozen: ['desk_frozen', 'The owner has frozen this desk.'], Paused: ['paused', 'Trading is paused right now.'], BadSignature: ['bad_signature', 'This desk does not accept this agent\u2019s key. Its owner can allow it on the desk\u2019s page.'], TradeExpired: ['trade_expired', 'This took too long. Try again.'], NonceAlreadyUsed: ['already_traded', 'This trade was already made.'],
};
/** Asks the contract first, so a trade it would refuse costs nothing and says why. */
export async function wouldRefuse(desk: string, t: SignedTrade, signature: Hex): Promise<{ code: string; message: string } | null> {
  try { await pub().call({ account: operator().address, to: getAddress(desk), data: encodeFunctionData({ abi: RovixDeskAbi, functionName: 'trade', args: [t, signature] }) }); return null; } catch (e: any) {
    const raw = e?.walk?.((x: any) => typeof x?.data === 'string' && x.data.length >= 10)?.data as Hex | undefined; let name = ''; try { name = decodeErrorResult({ abi: RovixDeskAbi, data: raw! }).errorName; } catch {}
    if (!name) console.error('trade refused:', e?.shortMessage ?? e?.message, raw?.slice(0, 74));
    const [code, message] = WHY[name] ?? ['trade_refused', 'This cannot be traded right now. Nothing moved.']; return { code, message };
  }
}

/** Writes a finished trade down from its receipt, and what is held now cost. */
export async function recordTrade(q: Query, fillId: string, r: { status: string; logs: any[] } | null) {
  const [f] = await q("select f.*, d.address from trade_fills f join trade_desks d on d.id = f.desk_id where f.id = $1 and f.status = 'sent' for update of f", [fillId]); if (!f) return;
  const e = r?.status === 'success' ? parseEventLogs({ abi: RovixDeskAbi, eventName: 'Traded', logs: r.logs.filter((l) => lower(l.address) === f.address) })[0] : undefined;
  if (!e) { await q("update trade_fills set status = 'failed', failure = $2, failure_code = $3 where id = $1", [f.id, r ? 'The price moved while this was on its way. Nothing was traded.' : 'The network did not take this. Nothing was traded.', r ? 'price_moved' : 'not_sent']); return; }
  const { units, usd, price, gain } = await settle(q, f.desk_id, e.args);
  await q("update trade_fills set status = 'done', units = $2, usd = $3, price = $4, gain = $5 where id = $1", [f.id, units, usd, price, gain]);
}
/** Works a trade into what the desk holds and what that cost. */
async function settle(q: Query, desk: string, e: { market: Address; buy: boolean; units: bigint; usdc: bigint }) {
  const m = (await listed()).get(lower(e.market))!, units = toEight(m, e.units), usd = e.usdc, [h] = await q('select units, cost from trade_holdings where desk_id = $1 and market = $2 for update', [desk, m.symbol]), had = { units: (h?.units ?? 0n) as bigint, cost: (h?.cost ?? 0n) as bigint };
  let gain: bigint | null = null, left = { units: had.units + units, cost: had.cost + usd };
  if (!e.buy) { const cost = had.units ? (had.cost * (units < had.units ? units : had.units)) / had.units : 0n; gain = usd - cost; left = { units: had.units > units ? had.units - units : 0n, cost: had.cost - cost }; }
  if (left.units > 0n) await q('insert into trade_holdings (desk_id, market, units, cost) values ($1,$2,$3,$4) on conflict (desk_id, market) do update set units = excluded.units, cost = excluded.cost', [desk, m.symbol, left.units, left.cost]); else await q('delete from trade_holdings where desk_id = $1 and market = $2', [desk, m.symbol]);
  return { symbol: m.symbol, units, usd, price: units ? (usd * 10_000_000_000n) / units : 0n, gain };
}
/** A sale the owner made from their own wallet. The same transaction is only ever counted once. */
export async function recordOwnerSale(q: Query, desk: Row, txHash: Hex) {
  const r = await pub().waitForTransactionReceipt({ hash: txHash, timeout: 30_000 }).catch(() => null); if (!r || r.status !== 'success') throw new ApiError(409, 'not_a_sale', 'That transaction did not sell anything from this desk.');
  const sales = parseEventLogs({ abi: RovixDeskAbi, eventName: 'Traded', logs: r.logs.filter((l) => lower(l.address) === desk.address) }).filter((e) => !e.args.buy); if (!sales.length) throw new ApiError(409, 'not_a_sale', 'That transaction did not sell anything from this desk.');
  await q('select id from trade_desks where id = $1 for update', [desk.id]); if ((await q('select 1 from trade_fills where desk_id = $1 and tx_hash = $2', [desk.id, txHash.toLowerCase()])).length) return;
  for (const e of sales) { const s = await settle(q, desk.id, e.args); await q("insert into trade_fills (id, desk_id, market, side, units, usd, price, gain, by, tx_hash) values ($1,$2,$3,'sell',$4,$5,$6,$7,'owner',$8)", [newId('trd'), desk.id, s.symbol, s.units, s.usd, s.price, s.gain, txHash.toLowerCase()]); }
}
