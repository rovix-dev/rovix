import { getAddress, isAddress, parseAbi, type Address } from 'viem';
import { RovixSharesV2Abi as RovixSharesAbi, RovixVaultV2Abi as RovixVaultAbi } from '@contracts/abi';
import { SHARE_STOCKS } from '@/lib/network';
import { db, type Query, type Row } from './db';
import { env } from './env';
import { ApiError } from './errors';
import { deployShares, lower, pub } from './chain';
import { NAMES, worth } from './stocks';
import { formatUsd } from '@/lib/money';

/**
 * Vaults of stocks. Each account has one, at an address known before it is opened. What it
 * holds, and what each agent may use, is always read from the chain and never kept here.
 */
const erc20 = parseAbi(['function balanceOf(address) view returns (uint256)', 'function symbol() view returns (string)', 'function name() view returns (string)']);
export const sharesOpen = () => !!env().shares;
export const hub = (): Address => { const s = env().shares; if (!s) throw new ApiError(503, 'stocks_not_ready', 'Paying from a vault is not switched on here.'); return s.address; };
const ask = <T>(functionName: string, args: unknown[] = []) => pub().readContract({ address: hub(), abi: RovixSharesAbi, functionName, args } as any) as Promise<T>;
const inVault = <T>(vault: Address, functionName: string, args: unknown[] = []) => pub().readContract({ address: vault, abi: RovixVaultAbi, functionName, args } as any) as Promise<T>;

export interface Listed { token: Address; symbol: string; name: string }
let list: { at: number; stocks: Listed[] } | undefined;
const vaults = new Map<string, Address>(), opened = new Set<string>();
export const forgetShares = () => { list = undefined; vaults.clear(); opened.clear(); };

/** The stocks that can be paid with. It is the contract's list, which can grow, so it is read again now and then. */
export async function listedShares(): Promise<Listed[]> {
  if (list && Date.now() - list.at < 600_000) return list.stocks;
  await deployShares(); const known = env().network.id === 8453 ? SHARE_STOCKS : [], at = Date.now();
  const stocks = await Promise.all((await ask<readonly Address[]>('stocks')).map(async (t) => { const k = known.find((s) => lower(s.token) === lower(t)); return k ? { token: getAddress(t), symbol: k.symbol, name: k.name } : { token: getAddress(t), ...(await describe(t)) }; }));
  for (const s of stocks) NAMES.set(lower(s.token), s.symbol);
  list = { at, stocks }; return stocks;
}
export async function describe(token: string): Promise<{ symbol: string; name: string }> { const address = getAddress(token), [symbol, name] = await Promise.all([pub().readContract({ address, abi: erc20, functionName: 'symbol' }), pub().readContract({ address, abi: erc20, functionName: 'name' })]); return { symbol: symbol.slice(0, 20), name: name.slice(0, 60) }; }
export async function vaultOf(account: string): Promise<Address> { const k = lower(account); let v = vaults.get(k); if (!v) { await deployShares(); v = await ask<Address>('vaultOf', [getAddress(account)]); vaults.set(k, v); } return v; }
export async function vaultOpened(vault: Address): Promise<boolean> { if (opened.has(vault)) return true; const yes = lower(await ask<Address>('accountOf', [vault])) !== '0x0000000000000000000000000000000000000000'; if (yes) opened.add(vault); return yes; }

/** What an owner keeps of a stock, in dollars. Agents spend `spare`, what it is worth above that. */
export interface Line { keep: bigint; spare: bigint; added: bigint; since: number }
export const linesOn = () => !!env().shares?.lines;
/** Null where there is no line. Throws while there is no price, so nothing is spent on a guess. */
export async function lineOf(vault: Address, token: Address): Promise<Line | null> {
  if (!linesOn()) return null;
  const [keep, worthNow, added, since] = await inVault<readonly [bigint, bigint, bigint, bigint]>(vault, 'gains', [token]);
  return since === 0n ? null : { keep, spare: worthNow > keep ? worthNow - keep : 0n, added, since: Number(since) };
}

export interface Held extends Listed { units: bigint; price: bigint | null; value: bigint | null }
export async function vaultHoldings(vault: Address): Promise<Held[]> {
  return Promise.all((await listedShares()).map(async (s) => {
    const [units, price] = await Promise.all([pub().readContract({ address: s.token, abi: erc20, functionName: 'balanceOf', args: [vault] }), ask<bigint>('priceOf', [s.token]).catch(() => null)]);
    return { ...s, units, price, value: price === null ? null : worth(units, price) };
  }));
}
const budgetFor = (vault: Address, agent: bigint, token: Address) => inVault<bigint>(vault, 'budget', [agent, token]);

export interface ShareOffer { vault: Address; token: Address; symbol: string; inStock: boolean; maxIn: bigint; spendable: bigint; free: bigint; /** True where the owner lets agents spend only what this stock has gained. */ lined: boolean }
const takes = (accepted: string[] | null | undefined, symbol: string) => !!accepted?.some((x) => x === '*' || x.toLowerCase() === symbol.toLowerCase());
/** A price can move between asking and settling. The payee still gets what the feed says at that moment, never more. */
const DRIFT = 200n;

/**
 * Which stock pays, and how. The stock itself goes to a payee that takes it. Anyone else gets
 * USDC from selling just enough. `order` is what the agent would rather use, first to last, and
 * without one a stock the payee takes directly comes before one that has to be sold.
 */
export async function shareOffer(q: Query, agent: Row, amount: bigint, fee: bigint, o: { order?: string[]; accepted?: string[] | null; inStock?: boolean } = {}): Promise<ShareOffer> {
  const vault = await vaultOf(agent.account), total = amount + fee;
  if (!(await vaultOpened(vault))) throw new ApiError(403, 'no_stock', 'This account holds no stock the agent may pay with.');
  const [all, slip, going] = await Promise.all([vaultHoldings(vault), inVault<bigint>(vault, 'slippageBps'),
    q("select stock, coalesce(sum(max_in), 0)::text as units, coalesce(sum(max_in) filter (where agent_id = $2), 0)::text as mine from payments where account = $1 and rail = 'shares' and status in ('authorized','submitted') group by stock", [agent.account, agent.id])]);
  const named = (o.order ?? []).map((w) => { const s = all.find((x) => x.symbol.toLowerCase() === w.toLowerCase() || (isAddress(w, { strict: false }) && lower(x.token) === lower(w))); if (!s) throw new ApiError(400, 'unknown_stock', `Rovix cannot pay with "${w}".`); return s; });
  if (o.inStock && !o.accepted?.length) throw new ApiError(400, 'stock_not_accepted', 'This payee does not take stock. It can be paid in USDC, from a stock that is sold.');
  const options = await Promise.all((named.length ? named : all.filter((s) => s.units > 0n)).filter((s) => s.price !== null && !(o.inStock && !takes(o.accepted, s.symbol))).map(async (s, i) => {
    const direct = o.inStock !== false && takes(o.accepted, s.symbol), wait = going.find((g) => g.stock === lower(s.token)), [budget, line] = await Promise.all([budgetFor(vault, agent.chain_id_num, s.token), lineOf(vault, s.token)]);
    const left = (x: bigint, y: bigint) => (x > y ? x - y : 0n), mine = left(budget, BigInt(wait?.mine ?? 0)), held = left(s.units, BigInt(wait?.units ?? 0)), gained = line ? left((line.spare * 10n ** 10n) / s.price!, BigInt(wait?.units ?? 0)) : held, free = [mine, held, gained].reduce((x, y) => (x < y ? x : y));
    const maxIn = direct ? ((await ask<bigint>('unitsFor', [s.token, total])) * (10_000n + DRIFT)) / 10_000n + 1n : await ask<bigint>('mostFor', [s.token, total, slip]);
    // Worth in dollars after the furthest price accepted, so what is promised here can really be paid.
    return { vault, token: s.token, symbol: s.symbol, inStock: direct, maxIn, free, lined: !!line && gained < mine && gained < held, spendable: (worth(free, s.price!) * 10_000n) / (10_000n + (direct ? DRIFT : slip)), rank: i };
  }));
  if (!options.length) { if (named.length && named.every((s) => s.price === null)) throw new ApiError(409, 'stock_price_old', `There is no recent price for ${named[0].symbol}, so it cannot be used right now.`); throw new ApiError(403, 'no_stock', 'This account holds no stock the agent may pay with.'); }
  const can = options.filter((x) => x.spendable >= total);
  const best = (xs: typeof options) => xs.sort((a, b) => (named.length ? a.rank - b.rank : Number(b.inStock) - Number(a.inStock) || (a.spendable < b.spendable ? 1 : -1)))[0];
  return can.length ? best(can) : options.sort((a, b) => (a.spendable < b.spendable ? 1 : -1))[0];
}

/** Said where the line is what stands in the way, and not the agent's own money. */
export const belowLine = (o: Pick<ShareOffer, 'symbol' | 'spendable'>) => `The owner lets agents spend only what ${o.symbol} has gained, and that is ${formatUsd(o.spendable)} right now.`;

/** What a stock can still pay of this agent's AI bills, the best one it has. Nothing where it may not, or where there is none. */
export async function stockForAi(q: Query, agent: Row): Promise<{ token: Address; left: bigint } | null> {
  if (!sharesOpen() || !agent.models) return null;
  try {
    const vault = await vaultOf(agent.account); if (!(await vaultOpened(vault))) return null;
    const o = await shareOffer(q, agent, 1n, 0n), [w] = await q("select coalesce(sum(case when status = 'open' then held else price end), 0)::text as n from ai_calls where account = $1 and source = 'stock' and charge_id is null and status in ('open','done')", [agent.account]), used = BigInt(w.n);
    return { token: o.token, left: o.spendable > used ? o.spendable - used : 0n };
  } catch (e) { if (e instanceof ApiError) return null; console.error('stock for AI:', (e as Error).message); return null; }
}

/** What agents have spent of a stock since House Money was first turned on for it, in dollars. All of it came out of gains. */
const spentSince = async (account: string, token: string) => BigInt((await (await db()).query("select coalesce(sum(p.amount + p.fee), 0)::text as n from payments p join stock_lines l on l.account = p.account and l.stock = p.stock where p.account = $1 and p.stock = $2 and p.rail in ('shares','models') and p.status = 'settled' and p.settled_at >= l.created_at", [lower(account), lower(token)]))[0].n);

/** This account's vaults from earlier versions that were opened. */
export async function olderVaults(account: string): Promise<Address[]> {
  return (await Promise.all((env().shares?.older ?? []).map(async (old) => { const vault = await pub().readContract({ address: old, abi: RovixSharesAbi, functionName: 'vaultOf', args: [getAddress(account)] }); return lower(await pub().readContract({ address: old, abi: RovixSharesAbi, functionName: 'accountOf', args: [vault] })) === '0x0000000000000000000000000000000000000000' ? null : vault; }))).filter((x) => !!x);
}

export interface Left { vault: Address; token: Address; symbol: string; units: bigint; budgets: { agent: string; units: bigint }[] }
/** Stocks that are still in an earlier vault, with what each agent was allowed there. Only the owner can move them. */
export async function leftBehind(account: string): Promise<Left[]> {
  const all = await listedShares(), agents = await (await db()).query("select chain_id_num from agents where account = $1 and status <> 'disabled' order by chain_id_num", [account]);
  return (await Promise.all((await olderVaults(account)).map((vault) => Promise.all(all.map(async (s) => { const units = await pub().readContract({ address: s.token, abi: erc20, functionName: 'balanceOf', args: [vault] }); return units ? { vault, token: s.token, symbol: s.symbol, units, budgets: (await Promise.all(agents.map(async (a) => ({ agent: a.chain_id_num.toString(), units: await budgetFor(vault, a.chain_id_num, s.token) })))).filter((b) => b.units > 0n) } : null; }))))).flat().filter((x) => !!x);
}

/** Everything the console shows about stocks. */
export async function sharesOverview(account: string) {
  const vault = await vaultOf(account), [is, all, agents] = await Promise.all([vaultOpened(vault), vaultHoldings(vault), (await db()).query("select id, chain_id_num from agents where account = $1 and status <> 'disabled' order by chain_id_num", [account])]);
  const mine = all.filter((s) => s.units > 0n);
  const [slippageBps, budgets, early] = await Promise.all([is ? inVault<bigint>(vault, 'slippageBps') : 300n,
    is ? Promise.all(agents.flatMap((a) => all.map(async (s) => ({ agentId: a.id as string, token: s.token, units: await budgetFor(vault, a.chain_id_num, s.token) })))) : [],
    // Sent to the account and not the vault. Still the owner's, and one step away.
    Promise.all(all.map(async (s) => ({ token: s.token, symbol: s.symbol, name: s.name, units: await pub().readContract({ address: s.token, abi: erc20, functionName: 'balanceOf', args: [getAddress(account)] }) })))]);
  const lines = new Map(is ? await Promise.all(mine.map(async (s) => { const l = s.price === null ? null : await lineOf(vault, s.token); return [s.token, l && { keep: l.keep, spare: l.spare, spent: await spentSince(account, s.token) }] as const; })) : []);
  return { hub: hub(), vault, opened: is, slippageBps, canLine: linesOn(), older: await leftBehind(account), holdings: mine.map((s) => ({ ...s, line: lines.get(s.token) ?? null })), budgets: budgets.filter((b) => b.units > 0n), inAccount: early.filter((s) => s.units > 0n), listed: all.map(({ token, symbol, name, price }) => ({ token, symbol, name, price })) };
}
