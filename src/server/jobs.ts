import { deployEarn, deployShares, deployTrade } from './chain';
import { db } from './db';
import { recordHoldings } from './fees';
import { closeLost } from './models';
import { chargeModels, chargeStocks, collectCredits, sealReceipts, sellStockFees, countAdded, sendEarnings, sendStatements, sendTrades, settlePending } from './payments';
import { readPurchases } from './own';
import { reconcileAccount, reconcileReserve } from './reconcile';
import { sync } from './sync';
import { raise, settle, tell } from './watch';
import { fillHistory, recordValues, runPlans } from './trading';

/** Everything that has to happen even when nobody is looking. Each step stands alone. */
export async function runJobs() {
  const out: Record<string, unknown> = {};
  const step = async (name: string, fn: () => Promise<unknown>) => {
    try { out[name] = await fn(); await settle((await db()).query, `job:${name}`); } catch (e) {
      out[name] = 'failed'; console.error(`job ${name}:`, e);
      await db().then((d) => raise(d.query, `job:${name}`, `It is the one called ${name}.`)).catch(() => {});
    }
  };
  await step('sync', async () => { const r = await sync(60), d = await db(); if (r.behind > 3000n) await raise(d.query, 'behind'); else await settle(d.query, 'behind'); return { behind: r.behind.toString() }; });
  await step('settle', async () => { await settlePending(); return 'done'; });
  await step('collect', () => collectCredits());
  await step('holders', () => recordHoldings());
  await step('models', async () => { await closeLost(); return chargeModels(); });
  await step('earnings', async () => { await deployEarn(); return sendEarnings(); });
  await step('stocks', async () => { await deployShares(); return { added: await countAdded(), charged: await chargeStocks(), feesSold: await sellStockFees() }; });
  await step('purchases', () => readPurchases());
  await step('receipts', () => sealReceipts());
  await step('statements', () => sendStatements());
  await step('trades', async () => { await deployTrade(); return sendTrades(); });
  await step('prices', () => fillHistory());
  await step('practice', async () => ({ trades: await runPlans(), desks: await recordValues() }));
  await step('reserve', async () => (await reconcileReserve())?.ok ?? null);
  await step('accounts', async () => {
    const rows = await (await db()).query("select address from accounts order by reconciled_at nulls first limit 50");
    let bad = 0;
    for (const r of rows) if ((await reconcileAccount(r.address))?.ok === false) bad++;
    return { checked: rows.length, mismatched: bad };
  });
  await step('alerts', () => tell());
  await step('cleanup', async () => {
    const d = await db();
    await d.query("delete from rate_limits where window_start < extract(epoch from now()) - 86400");
    await d.query("delete from reconciliations where ok and created_at < now() - interval '30 days'");
    await d.query("delete from oauth_codes where expires_at < now()");
    await d.query("delete from oauth_tokens where expires_at < now() - interval '1 day'");
    // An app that introduced itself and was never approved.
    await d.query("delete from oauth_clients c where created_at < now() - interval '30 days' and not exists (select 1 from oauth_grants where client_id = c.id)");
    return 'done';
  });
  return out;
}

/**
 * Run the jobs if nobody has for ten minutes. Called after ordinary API traffic, so a
 * busy site keeps itself up to date even where the host only allows a daily schedule.
 */
export async function runJobsIfDue(minutes = 10) {
  const d = await db();
  const due = await d.query(
    `insert into chain_state (key, value) values ('jobs_at', extract(epoch from now())::bigint)
     on conflict (key) do update set value = excluded.value where chain_state.value < excluded.value - $1 returning 1`, [minutes * 60]);
  if (due.length) await runJobs();
}
