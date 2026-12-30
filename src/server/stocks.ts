import { getAddress, parseAbi, type Address } from 'viem';
import { RovixAccountAbi, RovixStocksAbi } from '@contracts/abi';
import { SHARE_STOCKS, STOCKS } from '@/lib/network';
import { ApiError } from './errors';
import { getContracts, lower, pub } from './chain';
import { env } from './env';
import { db, type Query, type Row } from './db';

const erc20 = parseAbi(['function balanceOf(address) view returns (uint256)', 'function symbol() view returns (string)', 'function name() view returns (string)']);
/** Coinbase's stock tokens have 8 decimals and so do their feeds, so units times price over 10^10 is USDC units. */
const SCALE = 10n ** 10n;
export const worth = (units: bigint, price: bigint) => (units * price) / SCALE;

/**
 * Coinbase offers these tokens only to eligible people outside the United States, and leaves
 * it to each app to keep to that. The country comes from the host's own reading of the address.
 */
const NOT_OFFERED = new Set(['US', 'PR', 'GU', 'VI', 'AS', 'MP', 'UM']);
export const stocksOffered = (country: string | null) => !NOT_OFFERED.has((country ?? '').toUpperCase());
export function requireOffered(country: string | null) { if (!stocksOffered(country)) throw new ApiError(451, 'stocks_not_offered', 'Tokenized stocks are not offered to people in the United States.'); }

/** An agent asks from wherever its server is, so what counts is where its owner last opened the site from. */
export async function ownerMayUseStocks(account: string) { const [r] = await (await db()).query('select d.stocks from accounts a join developers d on d.id = a.developer_id where a.address = $1', [account]); if (r && !r.stocks) throw new ApiError(451, 'stocks_not_offered', 'Tokenized stocks are not offered where the owner of this account is.'); }

let listed: { at: number; stocks: { token: Address; symbol: string; name: string }[] } | undefined;
/** The stocks these contracts can sell. Names for the local test chain come from the token itself. */
async function listing() {
  if (listed) return listed.stocks;
  const c = await getContracts(), tokens = await pub().readContract({ address: c.stocks, abi: RovixStocksAbi, functionName: 'stocks' });
  const stocks = await Promise.all(tokens.map(async (token) => { const known = STOCKS.find((s) => s.token.toLowerCase() === token.toLowerCase()); return known && env().network.id === 8453 ? { token, symbol: known.symbol, name: known.name } : { token, symbol: await pub().readContract({ address: token, abi: erc20, functionName: 'symbol' }), name: await pub().readContract({ address: token, abi: erc20, functionName: 'name' }) }; }));
  listed = { at: Date.now(), stocks }; return stocks;
}
/** Names of stocks by address, ours and any the contracts listed later. */
export const NAMES = new Map(SHARE_STOCKS.map((s) => [s.token.toLowerCase(), s.symbol]));
export const forgetStocks = () => { listed = undefined; };

export interface Holding { token: Address; symbol: string; name: string; units: bigint; price: bigint | null; value: bigint | null }
export async function holdings(account: string): Promise<Holding[]> {
  const c = await getContracts(), all = await listing();
  return Promise.all(all.map(async (s) => {
    const [units, price] = await Promise.all([pub().readContract({ address: s.token, abi: erc20, functionName: 'balanceOf', args: [getAddress(account)] }), pub().readContract({ address: c.stocks, abi: RovixStocksAbi, functionName: 'priceOf', args: [s.token] }).catch(() => null)]);
    return { ...s, units, price, value: price === null ? null : worth(units, price) };
  }));
}
export const budgetOf = (account: string, agent: bigint, token: string) => pub().readContract({ address: getAddress(account), abi: RovixAccountAbi, functionName: 'stockBudget', args: [agent, getAddress(token)] });

export interface StockOffer { token: Address; symbol: string; maxIn: bigint; spendable: bigint; waiting: bigint }
/**
 * Which stock could cover this, and the most of it that would be sold. Spendable is what the
 * agent may use in dollars: the smaller of its budget and what the account holds, less what
 * payments already on their way may take.
 */
export async function offer(q: Query, agent: Row, total: bigint, wanted?: string): Promise<StockOffer> {
  const c = await getContracts(), all = await holdings(agent.account), slip = await pub().readContract({ address: getAddress(agent.account), abi: RovixAccountAbi, functionName: 'slippageBps' });
  const named = wanted ? all.filter((s) => s.symbol.toLowerCase() === wanted.toLowerCase() || lower(s.token) === lower(wanted)) : all;
  if (wanted && !named.length) throw new ApiError(400, 'unknown_stock', `Rovix cannot pay with "${wanted}".`);
  const going = await q("select stock, sum(max_in)::text as units from payments where agent_id = $1 and rail = 'stock' and status in ('authorized','submitted') group by stock", [agent.id]);
  let best: StockOffer | undefined;
  for (const s of named) {
    if (s.price === null) { if (wanted) throw new ApiError(409, 'stock_price_old', `There is no recent price for ${s.symbol}, so it cannot be sold right now.`); continue; }
    if (!s.units && !wanted) continue;
    const budget = await budgetOf(agent.account, agent.chain_id_num, s.token), waiting = BigInt(going.find((g) => g.stock === lower(s.token))?.units ?? 0), units = budget < s.units ? budget : s.units, free = units > waiting ? units - waiting : 0n;
    const maxIn = await pub().readContract({ address: c.stocks, abi: RovixStocksAbi, functionName: 'mostFor', args: [s.token, total, slip] });
    // Worth in dollars after the furthest price the owner accepts, so what is promised here can really be paid.
    const o = { token: s.token, symbol: s.symbol, maxIn, spendable: (worth(free, s.price) * 10_000n) / (10_000n + slip), waiting };
    if (!best || (o.spendable >= total && best.spendable < total) || o.spendable > best.spendable) best = o;
  }
  if (!best) throw new ApiError(403, 'no_stock', 'This account holds no stock the agent may pay with.');
  return best;
}

export async function stocksOverview(account: string) {
  const [all, agents] = await Promise.all([holdings(account), (await db()).query("select id, chain_id_num from agents where account = $1 and status <> 'disabled'", [account])]);
  const slip = await pub().readContract({ address: getAddress(account), abi: RovixAccountAbi, functionName: 'slippageBps' });
  const mine = all.filter((s) => s.units > 0n), budgets = await Promise.all(agents.flatMap((a) => mine.map(async (s) => ({ agentId: a.id as string, token: s.token, units: await budgetOf(account, a.chain_id_num, s.token) }))));
  return { slippageBps: slip, holdings: mine, budgets: budgets.filter((b) => b.units > 0n), listed: all.map(({ token, symbol, name, price }) => ({ token, symbol, name, price })) };
}
