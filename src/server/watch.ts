import { encodeAbiParameters, formatUnits, getAddress, keccak256, parseAbi, zeroAddress, type Address } from 'viem';
import { RovixProtocolAbi, RovixRevenueAbi, RovixSettlementAbi, RovixSharesV2Abi as RovixSharesAbi } from '@contracts/abi';
import { db, type Query, type Row } from './db';
import { env } from './env';
import { getContracts, lower, operator, protocolAddress, pub } from './chain';
import { ApiError } from './errors';
import { candidates } from './quadra';
import { hub, sharesOpen } from './shares';

/**
 * Things that need a person. Each has a short code, which is all the public health check says,
 * and a sentence for the admin. The hourly check on GitHub fails while there are any, and
 * GitHub writes to the owner of the repository. An address in ROVIX_ALERT_URL hears of new ones at once.
 */
export interface Problem { code: string; what: string; since: Date | null }
const SAYS: Record<string, string> = {
  gas_low: 'The server wallet is running out of ETH for network fees. Send it some, or payments will stop.', not_allowed: 'The server wallet is not an operator, so no payment can settle.', paused: 'Payments are paused.',
  reserve: 'The credits reserve does not match our records. Credit payments are on hold.', holds: 'An account is on hold because its records do not match Base.', stuck: 'A transaction has been waiting for Base for more than ten minutes.',
  behind: 'Our records are more than ten minutes behind Base.', ai_loss: 'More than $1 of AI was used today and could not be charged.', ai_key: 'The AI service refused our key or our credit there has run out. AI is off until that is fixed.', not_recorded: 'Something that happened on Base could not be written down. The account it belongs to is on hold.', job: 'A background job keeps failing.',
};

/** Writes one down, or notes that it is still there. */
export async function raise(q: Query, code: string, detail = '') {
  await q('insert into problems (code, detail) values ($1, $2) on conflict (code) do update set detail = excluded.detail, seen_at = now(), times = problems.times + 1', [code, detail.slice(0, 300)]).catch((e) => console.error('could not write down a problem:', e.message));
}
export const settle = async (q: Query, code: string) => { await q('delete from problems where code = $1', [code]); };

export async function problems(): Promise<Problem[]> {
  const d = await db(), out: Problem[] = [], add = (code: string, extra = '', since: Date | null = null) => out.push({ code, what: `${SAYS[code] ?? code}${extra ? ` ${extra}` : ''}`, since }), me = operator().address, c = await getContracts();
  const [gas, allowed, paused, [n]] = await Promise.all([pub().getBalance({ address: me }), pub().readContract({ address: c.settlement, abi: RovixSettlementAbi, functionName: 'isOperator', args: [me] }), pub().readContract({ address: protocolAddress(), abi: RovixProtocolAbi, functionName: 'paused' }),
    d.query(`select (select count(*) from accounts where hold is not null)::int as holds, (select count(*) from settlement_txs where status = 'sent' and created_at < now() - interval '10 minutes')::int as stuck, (select ok from reconciliations where scope = 'reserve' order by id desc limit 1) as reserve,
      (select coalesce(sum(price), 0) from ai_calls where status = 'written_off' and created_at > now() - interval '1 day')::text as lost`)]);
  if (gas < 500_000_000_000_000n && env().network.id !== 31337) add('gas_low', `It has ${Number(formatUnits(gas, 18)).toFixed(5)} ETH.`);
  if (!allowed) add('not_allowed'); if (paused) add('paused'); if (n.reserve === false) add('reserve'); if (n.holds) add('holds', n.holds > 1 ? `${n.holds} accounts in all.` : ''); if (n.stuck) add('stuck'); if (BigInt(n.lost) > 1_000_000n) add('ai_loss');
  for (const p of await d.query("select * from problems where seen_at > now() - interval '1 day' and (code not like 'job:%' or times > 1) order by since")) add(p.code.split(':')[0], p.detail, p.since);
  return out;
}

/** Tells the address in ROVIX_ALERT_URL about anything new. Works with Discord, Slack and ntfy as they are. */
export async function tell() {
  const d = await db(), now = await problems(), codes = now.map((p) => p.code), url = process.env.ROVIX_ALERT_URL?.trim();
  await d.query('delete from told where code <> all($1)', [codes]);
  for (const p of now) {
    if (!(await d.query('insert into told (code) values ($1) on conflict do nothing returning 1', [p.code])).length || !url) continue;
    const text = `Rovix: ${p.what}`; await fetch(url, { method: 'POST', ...(url.includes('ntfy') ? { body: text } : { headers: { 'content-type': 'application/json' }, body: JSON.stringify({ content: text, text }) }), signal: AbortSignal.timeout(8_000) }).catch((e) => console.error('could not send an alert:', e.message));
  }
  return codes;
}

let owner: { at: number; is: string } | undefined;
export const forgetAdmin = () => { owner = undefined; };
/** The admin is whoever the protocol contract says it is. */
export async function isAdmin(wallet: string): Promise<boolean> {
  if (!owner || Date.now() - owner.at > 60_000) owner = { at: Date.now(), is: lower(await pub().readContract({ address: protocolAddress(), abi: RovixProtocolAbi, functionName: 'owner' })) };
  return owner.is === wallet;
}
export async function adminView(dev: Row) {
  if (!(await isAdmin(dev.wallet))) throw new ApiError(403, 'not_admin', 'This page is for the wallet that runs Rovix.');
  const d = await db(), c = await getContracts(), me = operator().address, protocol = protocolAddress(), rev = <T>(functionName: any) => pub().readContract({ address: c.revenue, abi: RovixRevenueAbi, functionName }) as Promise<T>;
  // Every operator there has ever been was either first, or announced on the protocol contract.
  const named = [...new Set([me as string, ...(await d.query("select distinct args->>'operator' as a from chain_events where name = 'OperatorAnnounced' and address = $1", [lower(protocol)])).map((r) => r.a as string)].map((a) => getAddress(a)))];
  const operators = await Promise.all(named.map(async (a) => { const [active, ready, gas] = await Promise.all([pub().readContract({ address: c.settlement, abi: RovixSettlementAbi, functionName: 'isOperator', args: [a as Address] }), pub().readContract({ address: protocol, abi: RovixProtocolAbi, functionName: 'operatorReadyAt', args: [a as Address] }), pub().getBalance({ address: a as Address })]); return { address: a, ours: a === me, active, readyAt: ready ? Number(ready) : null, gas: formatUnits(gas, 18) }; }));
  const [paused, unsplit, deducted, usdc] = await Promise.all([pub().readContract({ address: protocol, abi: RovixProtocolAbi, functionName: 'paused' }), rev<bigint>('unsplit'), rev<bigint>('totalDeducted'), pub().readContract({ address: c.usdc, abi: parseAbi(['function balanceOf(address) view returns (uint256)']), functionName: 'balanceOf', args: [getAddress(dev.wallet)] })]);
  return { protocol, revenue: c.revenue, paused, operators: operators.filter((o) => o.ours || o.active || (o.readyAt && o.readyAt * 1000 > Date.now() - 14 * 86_400_000)), earned: unsplit, collected: deducted, wallet: usdc, problems: await problems(), zero: zeroAddress, ...(await stocksToAdd(c.usdc)) };
}

/** Stocks Quadra has as pairs that Rovix could list, and whether each has been announced yet. */
async function stocksToAdd(usdc: string) {
  if (!sharesOpen()) return { shares: null, toAdd: [] };
  const found = await candidates(usdc).catch((e) => { console.error('stocks to add:', e.message); return []; });
  return { shares: hub(), toAdd: await Promise.all(found.map(async (x) => { const at = Number(await pub().readContract({ address: hub(), abi: RovixSharesAbi, functionName: 'readyAt', args: [keccak256(encodeAbiParameters([{ type: 'address' }, { type: 'address' }, { type: 'address' }], [x.token, x.pool, x.feed]))] })); return { ...x, readyAt: at || null }; })) };
}
