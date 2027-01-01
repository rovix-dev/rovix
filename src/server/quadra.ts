import { getAddress, isAddress, parseAbi, type Address } from 'viem';
import { QUADRA } from '@/lib/network';
import { db } from './db';
import { env } from './env';
import { ApiError } from './errors';
import { lower, pub } from './chain';
import { describe, listedShares, olderVaults, vaultOf } from './shares';

/**
 * Quadra is a launchpad on Base whose coins can be paired with Coinbase's stocks. Its site says
 * which pairs it has and which coins a wallet launched. That is only a hint of where to look:
 * who a coin's fees go to, and how much is waiting, is read from its contract on Base.
 */
export const factoryAbi = parseAbi([
  'struct Key { address currency0; address currency1; uint24 fee; int24 tickSpacing; address hooks; }', 'struct Launch { address creator; address creatorRecipient; Key key; }',
  'function launches(address token) view returns (Launch)', 'function collect(address token) returns (uint256 amount0, uint256 amount1)', 'function CREATOR_SHARE_BPS() view returns (uint16)', 'function owed(address account, address currency) view returns (uint256)',
]);
const erc20 = parseAbi(['function decimals() view returns (uint8)', 'function balanceOf(address) view returns (uint256)']), NATIVE = '0x0000000000000000000000000000000000000000';
const here = () => env().network.id === QUADRA.chain;
async function ask(path: string, init: RequestInit = {}): Promise<any> {
  const r = await fetch(`${QUADRA.site}${path}`, { ...init, headers: { 'content-type': 'application/json', 'x-quadra': '1', ...init.headers }, signal: AbortSignal.timeout(12_000), cache: 'no-store' }).catch(() => null), body = r?.ok ? await r.json().catch(() => null) : null;
  if (!body) throw new ApiError(502, 'quadra_unavailable', 'Quadra is not answering right now. Try again in a minute.'); return body;
}

export interface Pair { symbol: string; name: string; token: Address }
/** Quadra's stock pairs, asked for once a day. If it does not answer, the last list stands. */
export async function pairs(fresh = false): Promise<{ at: Date | null; pairs: Pair[] }> {
  const d = await db(), [kept] = await d.query("select value, at, at > now() - interval '1 day' as recent from kept where key = 'quadra:pairs'");
  if (!here() || (kept?.recent && !fresh)) return { at: kept?.at ?? null, pairs: kept?.value ?? [] };
  try {
    const said = await ask('/api/bot', { method: 'POST', body: JSON.stringify({ command: 'pairs' }) }), rows: any[] = Array.isArray(said?.data?.stocks) ? said.data.stocks : [];
    const found = rows.filter((x) => typeof x?.symbol === 'string' && isAddress(x?.address ?? '', { strict: false })).slice(0, 1000).map((x) => ({ symbol: x.symbol.slice(0, 16), name: String(x.name ?? x.symbol).slice(0, 80), token: getAddress(x.address) }));
    if (!found.length) throw new Error('an empty list'); const [r] = await d.query("insert into kept (key, value) values ('quadra:pairs', $1) on conflict (key) do update set value = excluded.value, at = now() returning at", [JSON.stringify(found)]); return { at: r.at, pairs: found };
  } catch (e) { console.error('Quadra pairs:', (e as Error).message); return { at: kept?.at ?? null, pairs: kept?.value ?? [] }; }
}
/** The same list, saying which of them Rovix can pay with. */
export async function pairsView() { const [p, listed] = await Promise.all([pairs(), listedShares()]), ours = new Set(listed.map((s) => lower(s.token))); return { source: `${QUADRA.site}/launchpad/stocks`, at: p.at, pairs: p.pairs.map((x) => ({ ...x, payable: ours.has(lower(x.token)) })) }; }

export interface Side { token: string; symbol: string; decimals: number; amount: bigint }
export interface Coin { token: Address; symbol: string; name: string; pair: string; to: 'wallet' | 'vault' | 'older' | 'elsewhere'; recipient: Address; waiting: Side[]; page: string }
/** The coins this owner launched, where their fees go, and what is waiting. */
export async function coinsOf(owner: string, account: string, add?: string): Promise<Coin[]> {
  if (!here()) return [];
  const q = (await db()).query, [vault, older] = await Promise.all([vaultOf(account), olderVaults(account)]), key = `coins:${lower(account)}`, [kept] = await q('select value from kept where key = $1', [key]), added: string[] = kept?.value ?? [];
  const said = await ask(`/api/launchpad/coins?creator=${getAddress(owner)}`).catch((e) => { if (!added.length && !add) throw e; return {}; });
  const launched = (Array.isArray(said.coins) ? said.coins : []).filter((c: any) => isAddress(c?.token ?? '', { strict: false }) && lower(c.factory ?? '') === lower(QUADRA.factory)).map((c: any) => lower(c.token));
  const tokens = [...new Set([...(add ? [lower(add)] : []), ...added, ...launched])].slice(0, 20) as string[];
  const read = (functionName: string, args: unknown[]) => pub().readContract({ address: QUADRA.factory, abi: factoryAbi, functionName, args } as any) as Promise<any>, side = async (currency: string) => (currency === NATIVE ? { token: NATIVE, symbol: 'ETH', decimals: 18 } : { token: getAddress(currency), symbol: (await describe(currency)).symbol, decimals: await pub().readContract({ address: getAddress(currency), abi: erc20, functionName: 'decimals' }) });
  const share = tokens.length ? BigInt(await read('CREATOR_SHARE_BPS', [])) : 0n;
  const found = await Promise.all(tokens.map(async (t): Promise<Coin | null> => {
    const token = getAddress(t), l = await read('launches', [token]).catch(() => null); if (!l || ![l.creatorRecipient, l.creator].some((x) => [owner, vault, ...older].some((y) => lower(y) === lower(x)))) return null;
    const [what, a, b, got] = await Promise.all([describe(token), side(l.key.currency0), side(l.key.currency1), pub().simulateContract({ address: QUADRA.factory, abi: factoryAbi, functionName: 'collect', args: [token] }).then((r) => r.result, () => [0n, 0n] as const)]);
    const to = lower(l.creatorRecipient);
    return { token, ...what, pair: (lower(a.token) === t ? b : a).symbol, to: to === lower(owner) ? 'wallet' : to === lower(vault) ? 'vault' : older.some((x) => lower(x) === to) ? 'older' : 'elsewhere', recipient: l.creatorRecipient, waiting: [{ ...a, amount: (got[0] * share) / 10_000n }, { ...b, amount: (got[1] * share) / 10_000n }], page: `${QUADRA.site}/launchpad/t/${token}` };
  }));
  const mine = found.filter((x): x is Coin => !!x);
  if (add && !mine.some((c) => lower(c.token) === lower(add))) throw new ApiError(404, 'not_your_coin', 'That is not a Quadra coin whose fees go to you.');
  // One whose fees go to the vault may no longer be found by its creator, so it is remembered.
  const keep = mine.filter((c) => c.to === 'vault' || c.to === 'older' || lower(c.token) === lower(add ?? '')).map((c) => lower(c.token)).filter((t) => !added.includes(t as string));
  if (keep.length) await q('insert into kept (key, value) values ($1, $2) on conflict (key) do update set value = excluded.value, at = now()', [key, JSON.stringify([...added, ...keep].slice(-40))]);
  return mine;
}

/** What a vault got from coins that is not a stock Rovix lists: ETH, the coins themselves, and stocks without a price feed. */
export async function extras(vault: Address, coins: Coin[]): Promise<Side[]> {
  const ours = new Set((await listedShares()).map((s) => lower(s.token))), seen = new Map<string, Side>();
  for (const c of coins) for (const w of c.waiting) if (!ours.has(lower(w.token))) seen.set(lower(w.token), w);
  seen.set(NATIVE, { token: NATIVE, symbol: 'ETH', decimals: 18, amount: 0n });
  const all = await Promise.all([...seen.values()].map(async (s) => ({ ...s, amount: s.token === NATIVE ? await pub().getBalance({ address: vault }) : await pub().readContract({ address: getAddress(s.token), abi: erc20, functionName: 'balanceOf', args: [vault] }) })));
  return all.filter((s) => s.amount > 0n);
}

/** Pairs Rovix does not list yet but could: a Chainlink feed of Coinbase's on Base, and a deep USDC pool. For the admin, who still has to announce them. */
export async function candidates(usdc: string) {
  if (!here()) return [];
  const [{ pairs: all }, listed, feeds] = await Promise.all([pairs(), listedShares(), fetch('https://reference-data-directory.vercel.app/feeds-ethereum-mainnet-base-1.json', { signal: AbortSignal.timeout(12_000) }).then((r) => r.json()).catch(() => []) as Promise<any[]>]), ours = new Set(listed.map((s) => lower(s.token))), out: (Pair & { pool: Address; feed: Address; liquidity: number })[] = [];
  for (const p of all.filter((x) => !ours.has(lower(x.token)))) {
    const base = p.symbol.replace(/c$/, ''), mine = feeds.filter((f) => f?.docs?.baseAsset === base && /^Coinbase /.test(f.name ?? '') && isAddress(f.proxyAddress ?? '', { strict: false })), feed = mine.find((f) => /24\/7/.test(f.name)) ?? mine[0]; if (!feed) continue;
    const pools: any[] = await fetch(`https://api.dexscreener.com/token-pairs/v1/base/${p.token}`, { signal: AbortSignal.timeout(12_000) }).then((r) => r.json()).catch(() => []);
    const pool = (Array.isArray(pools) ? pools : []).filter((x) => isAddress(x?.pairAddress ?? '', { strict: false }) && [x.baseToken?.address, x.quoteToken?.address].some((t) => lower(t ?? '') === lower(usdc))).sort((a, b) => (b.liquidity?.usd ?? 0) - (a.liquidity?.usd ?? 0))[0];
    if ((pool?.liquidity?.usd ?? 0) >= 100_000) out.push({ ...p, pool: getAddress(pool.pairAddress), feed: getAddress(feed.proxyAddress), liquidity: Math.round(pool.liquidity.usd) });
  }
  return out;
}
