import { getAddress } from 'viem';
import { DAY, MONTH, windowStart } from '@/lib/policy';
import { db, type Row } from './db';
import { L, balances } from './ledger';

/** Shapes the API returns. Amounts are strings of USDC base units; addresses are checksummed. */
export const paymentView = (p: Row) => ({
  id: p.id, rail: p.rail, status: p.status, agentId: p.agent_id, agentName: p.agent_name, account: getAddress(p.account), payee: getAddress(p.payee), payeeName: p.provider_name ?? p.payee_label ?? null,
  serviceId: p.service_id, serviceName: p.service_name ?? null, requestId: p.request_id, category: p.category, amount: p.amount, fee: p.fee, total: p.amount + p.fee, refunded: p.refunded,
  direct: p.direct, failure: p.failure ? { code: p.failure_code, message: p.failure } : null, txHash: p.tx_hash, receiptId: p.receipt_id ?? null, createdAt: p.created_at, settledAt: p.settled_at,
});
export const PAYMENT_SELECT = `select p.*, a.name as agent_name, s.name as service_name, pr.name as provider_name, r.id as receipt_id from payments p join agents a on a.id = p.agent_id
  left join services s on s.id = p.service_id left join providers pr on pr.id = s.provider_id left join receipts r on r.payment_id = p.id`;

export async function agentViews(account: string, id?: string) {
  const d = await db(), now = Math.floor(Date.now() / 1000);
  const rows = await d.query(
    `select a.*, coalesce((select array_agg(address order by address) from agent_payees where agent_id = a.id), '{}') as payees,
      coalesce((select sum(amount + fee) from payments where agent_id = a.id and status <> 'failed' and created_at >= to_timestamp($2)), 0)::text as today,
      coalesce((select sum(amount + fee) from payments where agent_id = a.id and status <> 'failed' and created_at >= to_timestamp($3)), 0)::text as month,
      coalesce((select sum(amount + fee - refunded) from payments where agent_id = a.id and status in ('settled','accepted','refunded')), 0)::text as total,
      (select count(*) from payments where agent_id = a.id)::int as payments, (select max(created_at) from payments where agent_id = a.id) as last_payment
     from agents a where a.account = $1 and ($4::text is null or a.id = $4) order by a.chain_id_num`, [account, windowStart(now, DAY), windowStart(now, MONTH), id ?? null]);
  const b = await balances(d.query, rows.flatMap((a) => [L.agent(a.id), L.held(a.id), L.agentCredits(account, a.signer)]));
  const rel = await d.query('select signer, amount, release_at from credit_releases where account = $1', [account]);
  return rows.map((a) => {
    const r = rel.find((x) => x.signer === a.signer);
    return {
      id: a.id, number: a.chain_id_num, name: a.name, purpose: a.purpose, signer: getAddress(a.signer), status: a.held && a.status === 'active' ? 'held' : a.status,
      limits: { perPayment: a.per_payment, daily: a.daily, monthly: a.monthly, approvedPayeesOnly: a.approved_only }, categories: a.categories, payees: a.payees.map((x: string) => getAddress(x)),
      allocated: b.get(L.agent(a.id))! + b.get(L.held(a.id))!, available: b.get(L.agent(a.id))!, reserved: b.get(L.held(a.id))!, credits: b.get(L.agentCredits(account, a.signer))!,
      creditRelease: r ? { amount: r.amount, releaseAt: r.release_at } : null,
      spentToday: BigInt(a.today), spentThisMonth: BigInt(a.month), spentTotal: BigInt(a.total), payments: a.payments, lastPaymentAt: a.last_payment, createdAt: a.created_at,
    };
  });
}

export async function overview(account: string) {
  const d = await db(), agents = await agentViews(account);
  const b = await balances(d.query, [L.vault(account), L.free(account), L.credits(account)]);
  const [t] = await d.query(`select
    coalesce(sum(amount + fee - refunded) filter (where status in ('settled','accepted','refunded')), 0)::text as spent, coalesce(sum(amount) filter (where status in ('settled','accepted','refunded')), 0)::text as volume,
    coalesce(sum(fee) filter (where status in ('settled','accepted')), 0)::text as fees, count(*) filter (where status in ('authorized','submitted'))::int as pending from payments where account = $1`, [account]);
  const [f] = await d.query(`select coalesce(sum(l.amount) filter (where e.type in ('deposit','conversion')), 0)::text as funded, coalesce(-sum(l.amount) filter (where e.type = 'withdrawal'), 0)::text as withdrawn
    from ledger_entries e join ledger_lines l on l.entry_id = e.id and l.ledger_account = 'vault:' || e.account where e.account = $1`, [account]);
  const sum = (k: 'available' | 'reserved' | 'credits') => agents.reduce((s, a) => s + a[k], 0n);
  return {
    totals: {
      funded: BigInt(f.funded), withdrawn: BigInt(f.withdrawn), spent: BigInt(t.spent), volume: BigInt(t.volume), fees: BigInt(t.fees), pending: t.pending,
      inAccount: b.get(L.vault(account))!, free: b.get(L.free(account))!, withAgents: sum('available'), reserved: sum('reserved'),
      creditsFree: b.get(L.credits(account))!, creditsWithAgents: sum('credits'), activeAgents: agents.filter((a) => a.status === 'active').length,
    },
    agents,
  };
}
