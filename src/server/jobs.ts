import { db } from './db';
import { anchorReceipts, collectCredits, settlePending } from './payments';
import { reconcileAccount, reconcileReserve } from './reconcile';
import { sync } from './sync';

/** Everything that has to happen even when nobody is looking. Each step stands alone. */
export async function runJobs() {
  const out: Record<string, unknown> = {};
  const step = async (name: string, fn: () => Promise<unknown>) => { try { out[name] = await fn(); } catch (e) { out[name] = 'failed'; console.error(`job ${name}:`, e); } };
  await step('sync', async () => { const r = await sync(60); return { behind: r.behind.toString() }; });
  await step('settle', async () => { await settlePending(); return 'done'; });
  await step('collect', () => collectCredits());
  await step('receipts', () => anchorReceipts());
  await step('reserve', async () => (await reconcileReserve())?.ok ?? null);
  await step('accounts', async () => {
    const rows = await (await db()).query("select address from accounts order by reconciled_at nulls first limit 50");
    let bad = 0;
    for (const r of rows) if ((await reconcileAccount(r.address))?.ok === false) bad++;
    return { checked: rows.length, mismatched: bad };
  });
  await step('cleanup', async () => {
    const d = await db();
    await d.query("delete from rate_limits where window_start < extract(epoch from now()) - 86400");
    await d.query("delete from reconciliations where ok and created_at < now() - interval '30 days'");
    return 'done';
  });
  return out;
}
