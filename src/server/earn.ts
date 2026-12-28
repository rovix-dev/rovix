import { encodeFunctionData, erc4626Abi, getAddress, keccak256, stringToHex, type Address, type Hex } from 'viem';
import { RovixEarnAbi } from '@contracts/abi';
import { db, type Query } from './db';
import { env } from './env';
import { deployEarn, operator, pub } from './chain';

/**
 * Money an owner has lent out, and what it has earned. The contract keeps the deposit out of
 * our reach: a charge can only take what was earned, and only to Rovix's revenue. So the chain
 * is asked what is left, and the calls already made but not yet charged come off that.
 */
const address = () => env().earn!.address;
const read = <T>(functionName: string, args: unknown[] = []) => pub().readContract({ address: address(), abi: RovixEarnAbi, functionName, args } as any) as Promise<T>;

/** AI use paid from earnings that is not on chain yet. */
const waiting = async (q: Query, account: string) => BigInt((await q("select coalesce(sum(case when status = 'open' then held else price end), 0)::text as n from ai_calls where account = $1 and source = 'earnings' and settled_tx is null and status in ('open','done')", [account]))[0].n);

/** What this account's earnings can still pay for. Nothing is asked of the chain for the many who have never deposited. */
export async function earnedFor(q: Query, account: string): Promise<bigint> {
  if (!env().earn) return 0n;
  const [p] = await q("select e.owner from accounts a join earn_positions e on e.owner = a.owner where a.address = $1 and e.ai", [account]);
  return p ? read<bigint>('earned', [getAddress(p.owner)]).catch(() => 0n) : 0n;
}
export const earningsLeft = async (q: Query, account: string, earned: bigint) => { const used = earned ? await waiting(q, account) : 0n; return earned > used ? earned - used : 0n; };

let rate: { at: number; apy: number | null } | undefined;
/** What the vault paid over the last 30 days, as a yearly rate. Read from its share price, so it is what happened and not a promise. */
async function lately(): Promise<number | null> {
  if (rate && Date.now() - rate.at < 3_600_000) return rate.apy;
  const { network, earn } = env(), DAYS = 30, back = BigInt(DAYS * 86_400 * 5), one = 10n ** 24n;
  const apy = network.id !== 8453 ? null : await (async () => {
    const head = await pub().getBlockNumber(), at = (blockNumber: bigint) => pub().readContract({ address: earn!.vault, abi: erc4626Abi, functionName: 'convertToAssets', args: [one], blockNumber });
    const [now, then] = await Promise.all([at(head), at(head - back)]); return (Number(now) / Number(then)) ** (365 / DAYS) - 1;
  })().catch(() => null);
  rate = { at: Date.now(), apy }; return apy;
}

export async function earnView(account: string, owner: string) {
  const e = env().earn; if (!e) return { open: false as const };
  await deployEarn();
  const who = getAddress(owner), [[, deposited, closed], worth, earned, apy, used] = await Promise.all([read<[bigint, bigint, boolean]>('positions', [who]), read<bigint>('worth', [who]), read<bigint>('earned', [who]), lately(), (await db()).query("select coalesce(sum(price), 0)::text as n from ai_calls where account = $1 and source = 'earnings' and status = 'done'", [account])]);
  const left = await earningsLeft((await db()).query, account, earned);
  return { open: true as const, contract: e.address, vault: e.vault, deposited, worth, earned: left, spent: BigInt(used[0].n), ai: !closed, apy };
}

/**
 * Charge earnings for the AI they paid for, many calls at once. `submit` signs and sends.
 * What an owner has since taken out cannot be charged, and we carry that.
 */
export async function chargeEarnings(everything: boolean, only: string | null, submit: (to: Address, args: any[], refs: string[], gas: bigint) => Promise<unknown>): Promise<number> {
  if (!env().earn) return 0;
  const d = await db(), due = await d.query(`select a.address, a.owner from accounts a join lateral (select sum(price) as owed, min(created_at) as since from ai_calls where account = a.address and source = 'earnings' and status = 'done' and price > 0 and charge_ref is null) x on true
    where ($2::text is null or a.address = $2) and not exists (select 1 from earn_positions e where e.owner = a.owner and e.rest_until > now()) and x.owed is not null and (x.owed >= 1000000 or ($1 and x.owed > 0) or (x.owed >= 10000 and x.since < now() - interval '1 hour') or x.since < now() - interval '1 day') order by x.since limit 20`, [everything, only]);
  const items: { owner: Address; amount: bigint; ref: Hex }[] = [];
  for (const a of due) {
    const most = await read<bigint>('earned', [getAddress(a.owner)]), calls = await d.query("select id, price, created_at < now() - interval '1 hour' as old from ai_calls where account = $1 and source = 'earnings' and status = 'done' and price > 0 and charge_ref is null order by created_at, id limit 5000", [a.address]);
    const taken: string[] = []; let amount = 0n; for (const c of calls) { if (amount + c.price > most) break; amount += c.price; taken.push(c.id); }
    if (!taken.length) { await d.query("update ai_calls set status = 'written_off' where id = any($1)", [calls.filter((c) => c.old || everything).map((c) => c.id)]); continue; }
    const ref = keccak256(stringToHex(`${taken[0]}:${taken.length}:${Date.now()}`)), item = { owner: getAddress(a.owner), amount, ref };
    // Asked first, so one the contract would refuse cannot hold up the others.
    const ok = await pub().call({ account: operator().address, to: address(), data: encodeFunctionData({ abi: RovixEarnAbi, functionName: 'charge', args: [[item]] }) }).then(() => true, () => false);
    if (!ok) { await d.query("update earn_positions set rest_until = now() + interval '1 hour' where owner = $1", [a.owner]); continue; }
    await d.query('update ai_calls set charge_ref = $1 where id = any($2)', [ref, taken]); items.push(item);
  }
  if (!items.length) return 0;
  await submit(address(), [items], items.map((i) => i.ref), 200_000n + 1_000_000n * BigInt(items.length));
  return items.length;
}
/** A charge that did not go through. Its calls are owed again. */
export const releaseCharge = async (q: Query, refs: string[]) => { await q('update ai_calls set charge_ref = null where charge_ref = any($1) and settled_tx is null', [refs]); };
