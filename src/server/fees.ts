import { parseAbi } from 'viem';
import { RovixProtocolAbi } from '@contracts/abi';
import { env } from './env';
import { protocolAddress, pub } from './chain';
import { db, type Query } from './db';

const erc20 = parseAbi(['function balanceOf(address) view returns (uint256)', 'function decimals() view returns (uint8)']);
const places = new Map<string, bigint>();
let standard: { bps: number; at: number } | undefined;

export async function standardFeeBps(): Promise<number> {
  if (standard && Date.now() - standard.at < 30_000) return standard.bps;
  const bps = Number(await pub().readContract({ address: protocolAddress(), abi: RovixProtocolAbi, functionName: 'standardFeeBps' }));
  standard = { bps, at: Date.now() };
  return bps;
}

const DAY = "interval '24 hours'";
type Token = NonNullable<ReturnType<typeof env>['token']>;
async function look(q: Query, token: Token, wallet: string): Promise<void> {
  const balance = await pub().readContract({ address: token.address, abi: erc20, functionName: 'balanceOf', args: [wallet as `0x${string}`] });
  await q('insert into token_snapshots (wallet, balance) values ($1,$2) on conflict do nothing', [wallet, balance.toString()]);
}
/** What one whole token is in its smallest unit. It cannot change, so it is read once. */
async function whole(token: Token): Promise<bigint> {
  if (!places.has(token.address)) places.set(token.address, 10n ** BigInt(await pub().readContract({ address: token.address, abi: erc20, functionName: 'decimals' })));
  return places.get(token.address)!;
}

/**
 * Every account owner's balance, once an hour. A discount counts the lowest balance of the day, and
 * that means nothing if the only times anyone looks are the times its holder chooses.
 */
export async function recordHoldings(): Promise<number> {
  const { token } = env(); if (!token) return 0;
  const q = (await db()).query, due = await q("select owner as wallet from accounts where not exists (select 1 from token_snapshots s where s.wallet = accounts.owner and s.taken_at > now() - interval '50 minutes') order by (select max(taken_at) from token_snapshots s where s.wallet = accounts.owner) nulls first limit 500");
  let failed = 0; for (let i = 0; i < due.length; i += 20) failed += (await Promise.allSettled(due.slice(i, i + 20).map((r) => look(q, token, r.wallet)))).filter((r) => r.status === 'rejected').length;
  await q("delete from token_snapshots where taken_at < now() - interval '3 days'");
  if (failed && failed === due.length) throw new Error('no token balance could be read');
  return due.length - failed;
}

export interface Holding { bps: number; /** Whole tokens at the last look. */ held: number; /** A lower fee that is on its way, and when it starts. */ next: { bps: number; at: Date } | null }
/** Where a wallet stands: its fee now, and the one it is on the way to. */
export async function holdingOf(q: Query, wallet: string): Promise<Holding | null> {
  const base = await standardFeeBps(), { token } = env(); if (!token) return null;
  try {
    const [last] = await q("select taken_at > now() - interval '15 minutes' as fresh from token_snapshots where wallet = $1 order by taken_at desc limit 1", [wallet]);
    if (!last?.fresh) await look(q, token, wallet);
    const one = await whole(token), tier = (units: string | null) => (units === null ? undefined : token.tiers.find((t) => BigInt(units) >= t.min * one));
    // No reading from a day ago means no proof of holding for a day, so no discount.
    const [r] = await q(`select (select balance from token_snapshots where wallet = $1 order by taken_at desc limit 1)::text as now,
      (select min(balance) from token_snapshots where wallet = $1 and taken_at >= (select max(taken_at) from token_snapshots where wallet = $1 and taken_at <= now() - ${DAY}))::text as low`, [wallet]);
    const earned = tier(r.low), bps = earned ? Math.min(earned.bps, base) : base, coming = tier(r.now); let next: Holding['next'] = null;
    if (coming && coming.bps < bps) {
      // It starts a day after the first look that found enough, counting from the last one that did not.
      const [s] = await q(`select min(taken_at) + ${DAY} as at from token_snapshots where wallet = $1 and taken_at > coalesce((select max(taken_at) from token_snapshots where wallet = $1 and balance < $2::numeric), '-infinity')`, [wallet, (coming.min * one).toString()]);
      if (s?.at) next = { bps: coming.bps, at: new Date(s.at) };
    }
    return { bps, held: Number(BigInt(r.now ?? 0) / one), next };
  } catch (e) {
    console.error('could not read the token balance:', (e as Error).message);
    return { bps: base, held: 0, next: null };
  }
}

/**
 * The owner's fee. A discount counts the lowest balance seen over the last 24 hours,
 * so tokens borrowed or passed around for one payment earn nothing.
 */
export const feeBpsFor = async (q: Query, wallet: string): Promise<number> => (await holdingOf(q, wallet))?.bps ?? standardFeeBps();
