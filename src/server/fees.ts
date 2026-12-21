import { parseAbi } from 'viem';
import { RovixProtocolAbi } from '@contracts/abi';
import { env } from './env';
import { protocolAddress, pub } from './chain';
import type { Query } from './db';

const erc20 = parseAbi(['function balanceOf(address) view returns (uint256)', 'function decimals() view returns (uint8)']);
let standard: { bps: number; at: number } | undefined;

export async function standardFeeBps(): Promise<number> {
  if (standard && Date.now() - standard.at < 30_000) return standard.bps;
  const bps = Number(await pub().readContract({ address: protocolAddress(), abi: RovixProtocolAbi, functionName: 'standardFeeBps' }));
  standard = { bps, at: Date.now() };
  return bps;
}

/**
 * The owner's fee. A discount counts the lowest balance seen over the last 24 hours,
 * so tokens borrowed or passed around for one payment earn nothing.
 */
export async function feeBpsFor(q: Query, wallet: string): Promise<number> {
  const base = await standardFeeBps(), { token } = env();
  if (!token) return base;
  try {
    const [last] = await q("select taken_at > now() - interval '15 minutes' as fresh from token_snapshots where wallet = $1 order by taken_at desc limit 1", [wallet]);
    if (!last?.fresh) {
      const balance = await pub().readContract({ address: token.address, abi: erc20, functionName: 'balanceOf', args: [wallet as `0x${string}`] });
      await q('insert into token_snapshots (wallet, balance) values ($1,$2) on conflict do nothing', [wallet, balance.toString()]);
      await q("delete from token_snapshots where wallet = $1 and taken_at < now() - interval '3 days'", [wallet]);
    }
    // No reading from a day ago means no proof of holding for a day, so no discount.
    const [old] = await q("select max(taken_at) as at from token_snapshots where wallet = $1 and taken_at <= now() - interval '24 hours'", [wallet]);
    if (!old?.at) return base;
    const [r] = await q(`select min(balance)::text as low from token_snapshots where wallet = $1 and taken_at >=
      (select max(taken_at) from token_snapshots where wallet = $1 and taken_at <= now() - interval '24 hours')`, [wallet]);
    const decimals = await pub().readContract({ address: token.address, abi: erc20, functionName: 'decimals' });
    const tier = token.tiers.find((t) => BigInt(r.low) >= t.min * 10n ** BigInt(decimals));
    return tier ? Math.min(tier.bps, base) : base;
  } catch (e) {
    console.error('could not read the token balance:', (e as Error).message);
    return base;
  }
}
