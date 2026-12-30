import type { Query } from './db';

/**
 * Double-entry ledger in USDC base units. Debits are positive, credits negative, and
 * every entry sums to zero.
 *
 * Money Rovix's contracts hold (debit side):
 *   vault:<account>            USDC in a developer's RovixAccount
 *   reserve                    USDC behind credits
 *   revenue                    USDC fees in RovixRevenue
 *   shortfall:<account>        credits owed that the owner released before collection
 * Who it belongs to (credit side):
 *   free:<account>             not set aside for any agent
 *   agent:<agent>              set aside for an agent
 *   agent:<agent>:held         reserved for payments in progress
 *   agent:<agent>:ai           used on AI models, not yet charged on chain
 *   credits:<account>          credits not given to an agent
 *   credits:<account>:<key>    credits given to an agent's key
 *   owed:<payee>               earned by a provider in credits, not yet collected
 *   fees:accrued               fees on credit payments, not yet collected
 *   income:payments | income:redemptions | income:models
 *   (costs and shares paid out reduce income through contra accounts on the debit side)
 *   spent:deductions | spent:shares
 */
export const L = {
  vault: (a: string) => `vault:${a}`, reserve: 'reserve', revenue: 'revenue', shortfall: (a: string) => `shortfall:${a}`,
  free: (a: string) => `free:${a}`, agent: (id: string) => `agent:${id}`, held: (id: string) => `agent:${id}:held`, ai: (id: string) => `agent:${id}:ai`,
  credits: (a: string) => `credits:${a}`, agentCredits: (a: string, signer: string) => `credits:${a}:${signer}`,
  owed: (p: string) => `owed:${p}`, accrued: 'fees:accrued',
  incomePayments: 'income:payments', incomeRedemptions: 'income:redemptions', incomeModels: 'income:models',
  /** Sent to the revenue contract by someone who owed it nothing. */
  incomeOther: 'income:other',
  deductions: 'spent:deductions', shares: 'spent:shares',
} as const;

const DEBIT_SIDE = /^(vault:|reserve$|revenue$|shortfall:|spent:)/;
const sideOf = (id: string) => (DEBIT_SIDE.test(id) ? 'debit' : 'credit');

export interface Entry {
  type: 'deposit' | 'ai_hold' | 'ai_usage' | 'ai_charge' | 'withdrawal' | 'allocation' | 'reservation' | 'release' | 'payment' | 'payment_accepted' | 'provider_settlement'
    | 'refund' | 'credit_issue' | 'credit_allocation' | 'credit_release' | 'credit_redemption' | 'fee_received' | 'revenue_deduction' | 'revenue_share' | 'stock_fees';
  account?: string | null; agentId?: string | null; paymentId?: string | null; txHash?: string | null; memo?: string | null; reverses?: bigint | null;
  /** [debit account, credit account, amount] */
  moves: [debit: string, credit: string, amount: bigint][];
}

export class LedgerError extends Error {}
export async function post(q: Query, e: Entry): Promise<bigint | null> {
  const lines = new Map<string, bigint>();
  for (const [debit, credit, amount] of e.moves) {
    if (amount < 0n) throw new LedgerError('ledger amounts cannot be negative');
    if (amount === 0n || debit === credit) continue;
    lines.set(debit, (lines.get(debit) ?? 0n) + amount);
    lines.set(credit, (lines.get(credit) ?? 0n) - amount);
  }
  const rows = [...lines].filter(([, v]) => v !== 0n).sort(([a], [b]) => (a < b ? -1 : 1));
  if (!rows.length) return null;
  const ids = rows.map(([id]) => id);
  await q('insert into ledger_accounts (id, side) select * from unnest($1::text[], $2::text[]) on conflict do nothing', [ids, ids.map(sideOf)]);
  // Lock in a fixed order so two entries can never wait on each other.
  await q('select id from ledger_accounts where id = any($1) order by id for update', [ids]);
  const [{ id }] = await q<{ id: bigint }>(
    'insert into ledger_entries (type, account, agent_id, payment_id, tx_hash, memo, reverses) values ($1,$2,$3,$4,$5,$6,$7) returning id',
    [e.type, e.account ?? null, e.agentId ?? null, e.paymentId ?? null, e.txHash ?? null, e.memo ?? null, e.reverses ?? null]);
  for (const [account, amount] of rows) await q('insert into ledger_lines (entry_id, ledger_account, amount) values ($1,$2,$3)', [id, account, amount]);
  return id;
}

/** Natural balance: always zero or more. */
export async function balances(q: Query, ids: string[]): Promise<Map<string, bigint>> {
  const rows = await q('select id, abs(balance) as balance from ledger_accounts where id = any($1)', [ids]);
  const out = new Map(ids.map((i) => [i, 0n]));
  for (const r of rows) out.set(r.id, BigInt(r.balance));
  return out;
}
export const balance = async (q: Query, id: string) => (await balances(q, [id])).get(id)!;
