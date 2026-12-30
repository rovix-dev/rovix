import { getAddress, type Address } from 'viem';
import { getContracts, lower, protocolAddress, pub } from './chain';
import { db, newId, withLease, type Query, type Row } from './db';
import { env } from './env';
import { issuePurchaseReceipt } from './receipts';
import { sentBy } from './sync';

/**
 * What agents buy from their own wallets. Most x402 services take a signature from a plain wallet,
 * so an agent first tops its own up, under all its limits, and pays from there. Base says who was
 * paid and how much. The name of the service comes from the agent, and is only ever a label.
 */
export const PURCHASE_SELECT = 'select u.*, a.name as agent_name, r.id as receipt_id from purchases u join agents a on a.id = u.agent_id left join receipts r on r.payment_id = u.id';
const host = (url: string | null) => { try { return url ? new URL(url).host : null; } catch { return null; } };
export const purchaseView = (u: Row) => ({
  id: u.id, rail: 'own', status: 'settled', agentId: u.agent_id, agentName: u.agent_name, account: getAddress(u.account), payee: getAddress(u.payee), payeeName: host(u.url), url: u.url,
  serviceId: null, serviceName: null, requestId: null, category: null, amount: u.amount as bigint, fee: 0n, total: u.amount as bigint, refunded: 0n, direct: false, topUp: false, failure: null, txHash: u.tx_hash, receiptId: u.receipt_id ?? null, createdAt: u.created_at as Date, settledAt: u.created_at as Date, stock: null,
});

/** An agent says what it bought. Kept until Base shows the payment. */
export async function notePurchase(agent: Row, n: { payee: string; amount: string; url: string; txHash?: string }, wait: boolean) {
  const d = await db(), { origin, pathname } = new URL(n.url);
  const [{ id }] = await d.query('insert into purchase_notes (agent_id, payee, amount, url, tx_hash) values ($1,$2,$3,$4,$5) returning id', [agent.id, lower(n.payee), n.amount, `${origin}${pathname}`.slice(0, 300), n.txHash ? lower(n.txHash) : null]);
  if (!wait) return null;
  for (const until = Date.now() + 9_000; ; await new Promise((ok) => setTimeout(ok, env().network.id === 31337 ? 60 : 900))) {
    await readPurchases().catch((e) => console.error('purchases:', (e as Error).message));
    const [u] = await d.query(`${PURCHASE_SELECT} join purchase_notes n on n.purchase_id = u.id where n.id = $1`, [id]);
    if (u || Date.now() > until) return u ? purchaseView(u) : null;
  }
}

/** Follow the wallets that were topped up, from where this last stopped. */
export async function readPurchases(): Promise<number> {
  return (await withLease('purchases', 60, async () => {
    // The newest block first and the list of wallets after it, so none can be topped up in between and be missed.
    const d = await db(), key = `purchases:${lower(protocolAddress())}`, head = (await pub().getBlockNumber({ cacheTime: 0 })) - BigInt(env().confirmations), stop = Date.now() + 30_000; await getContracts();
    const who = await d.query("select distinct on (p.signer) p.signer, p.agent_id, p.account, a.chain_id_num from payments p join agents a on a.id = p.agent_id where p.payee = p.signer and p.status <> 'failed' order by p.signer, p.created_at desc");
    if (!who.length) return 0;
    const [at] = await d.query('select value from chain_state where key = $1', [key]), [first] = at ? [] : await d.query('select min(e.block) as block from payments p join chain_events e on e.tx_hash = p.tx_hash where p.payee = p.signer');
    let from: bigint | undefined = at ? BigInt(at.value) + 1n : first?.block == null ? undefined : BigInt(first.block), found = 0;
    while (from !== undefined && from <= head && Date.now() < stop) {
      const { events, to } = await sentBy(from, head, who.map((w) => w.signer as Address)), times = new Map<bigint, Date>();
      for (const b of new Set(events.map((e) => e.block))) times.set(b, new Date(Number((await pub().getBlock({ blockNumber: b })).timestamp) * 1000));
      await d.tx(async (q) => {
        for (const e of events) {
          const w = who.find((x) => x.signer === lower(e.args.from)), payee = lower(e.args.to), amount = BigInt(e.args.value);
          if (!w || !amount || payee === w.account || payee === w.signer) continue; // Change that went back is a deposit, and is written down there.
          const [u] = await q('insert into purchases (id, account, agent_id, signer, payee, amount, tx_hash, log_index, block, created_at) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) on conflict do nothing returning *', [newId('pur'), w.account, w.agent_id, w.signer, payee, amount, lower(e.tx), e.index, e.block, times.get(e.block)]);
          if (u) { found++; await issuePurchaseReceipt(q, u, w.chain_id_num); }
        }
        await name(q);
        await q('insert into chain_state (key, value) values ($1, $2) on conflict (key) do update set value = excluded.value', [key, to]);
      });
      from = to + 1n;
    }
    // Something may have been read before the agent had said what it was.
    await d.tx(name); return found;
  })) ?? 0;
}

/** Put the agent's names to the payments they are for: same agent, same payee, same amount, and the same transaction where it gave one. */
async function name(q: Query) {
  for (const n of await q("select * from purchase_notes where purchase_id is null and created_at > now() - interval '1 day' order by id limit 500")) {
    const [u] = await q('update purchases set url = $4 where id = (select id from purchases where agent_id = $1 and payee = $2 and amount = $3 and url is null and ($5::text is null or tx_hash = $5) order by block desc, log_index desc limit 1) returning id', [n.agent_id, n.payee, n.amount, n.url, n.tx_hash]);
    if (u) await q('update purchase_notes set purchase_id = $2 where id = $1', [n.id, u.id]);
  }
}
