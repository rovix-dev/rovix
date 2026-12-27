import { parseAbi, type Address } from 'viem';
import { RovixAccountAbi, RovixReserveAbi } from '@contracts/abi';
import { db } from './db';
import { getContracts, lower, protocolAddress, pub } from './chain';
import { L, balances } from './ledger';

const erc20 = parseAbi(['function balanceOf(address) view returns (uint256)']);
export interface Check { name: string; ledger: string; chain: string; ok: boolean }

/**
 * Compare the ledger with the contracts at the exact block the ledger has reached.
 * A mismatch puts the account on hold, so nothing more is spent until it is explained.
 */
export async function reconcileAccount(address: string): Promise<{ ok: boolean; checks: Check[]; block: bigint } | null> {
  const d = await db(), c = await getContracts(), a = address as Address;
  const cursor = async () => (await d.query('select value from chain_state where key = $1', [`cursor:${lower(protocolAddress())}`]))[0]?.value as bigint | undefined;
  const block = await cursor();
  if (block === undefined) return null;

  const agents = await d.query('select id, chain_id_num, signer, name from agents where account = $1 order by chain_id_num', [address]);
  const at = { blockNumber: block } as const;
  const [vault, allocated, credits, ...chainAgents] = await Promise.all([
    pub().readContract({ address: c.usdc, abi: erc20, functionName: 'balanceOf', args: [a], ...at }),
    pub().readContract({ address: a, abi: RovixAccountAbi, functionName: 'totalAllocated', ...at }),
    pub().readContract({ address: c.reserve, abi: RovixReserveAbi, functionName: 'balanceOf', args: [a], ...at }),
    ...agents.map((g) => pub().readContract({ address: a, abi: RovixAccountAbi, functionName: 'getAgent', args: [g.chain_id_num], ...at })),
  ]);
  const ids = [L.vault(address), L.free(address), L.credits(address), ...agents.flatMap((g) => [L.agent(g.id), L.held(g.id), L.ai(g.id)])];
  const b = await balances(d.query, ids);
  if ((await cursor()) !== block) return null; // The ledger moved while we read. Try again next time.

  const check = (name: string, ledger: bigint, chain: bigint): Check => ({ name, ledger: ledger.toString(), chain: chain.toString(), ok: ledger === chain });
  const perAgent = agents.map((g, i) => check(`With ${g.name}`, b.get(L.agent(g.id))! + b.get(L.held(g.id))! + b.get(L.ai(g.id))!, (chainAgents[i] as any).allocation));
  const checks = [
    check('USDC in the account', b.get(L.vault(address))!, vault), check('Free to use', b.get(L.free(address))!, vault - allocated),
    check('Credits not given to an agent', b.get(L.credits(address))!, credits), ...perAgent,
  ];
  const ok = checks.every((x) => x.ok), HOLD = 'The ledger and the chain do not match. This is being checked.';
  await d.query('insert into reconciliations (scope, ok, block, detail) values ($1,$2,$3,$4)', [address, ok, block, JSON.stringify(checks)]);
  await d.query(`update accounts set reconciled_at = now(), hold = case when $2 then nullif(hold, $3) else coalesce(hold, $3) end where address = $1`, [address, ok, HOLD]);
  if (!ok) console.error('reconciliation failed for', address, JSON.stringify(checks.filter((x) => !x.ok)));
  return { ok, checks, block };
}

/** The reserve, across everyone: USDC held, credits owed on chain, credits owed in the ledger. */
export async function reconcileReserve() {
  const d = await db(), c = await getContracts();
  const [{ value: block } = { value: undefined }] = await d.query('select value from chain_state where key = $1', [`cursor:${lower(protocolAddress())}`]);
  if (block === undefined) return null;
  const [held, owed] = await pub().readContract({ address: c.reserve, abi: RovixReserveAbi, functionName: 'backing', blockNumber: block });
  const [{ ledger }] = await d.query("select coalesce(sum(balance), 0)::text as ledger from ledger_accounts where id = 'reserve'");
  const ok = held >= owed && BigInt(ledger) === owed;
  await d.query('insert into reconciliations (scope, ok, block, detail) values ($1,$2,$3,$4)', ['reserve', ok, block, JSON.stringify({ held: held.toString(), owed: owed.toString(), ledger })]);
  return { ok, held, owed, ledger: BigInt(ledger), block };
}
