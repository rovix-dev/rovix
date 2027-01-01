import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, it } from 'vitest';
import { closeDb, db } from '@/server/db';
import { env, resetEnv } from '@/server/env';
import { EARN, NETWORKS, RELEASE, SHARE_STOCKS, SHARES, SHARES_NEXT, STOCKS, TRADE } from '@/lib/network';
import { earnRelease, release, sharesRelease, tradeRelease } from '@/server/release';
import { MIGRATIONS } from '@/server/schema';
import { L, balance, post } from '@/server/ledger';

afterAll(async () => { await closeDb(); });

it('ships contracts that land at the address the site expects', () => {
  // If this fails, the contracts changed. They need a new address in RELEASE, and a plan for whoever has money in the old ones.
  expect(release(NETWORKS[8453].usdc!, RELEASE.admin, RELEASE.operator).address).toBe(RELEASE.current);
  expect(earnRelease(RELEASE.current, EARN.vault).address).toBe(EARN.address); expect(tradeRelease(RELEASE.current).address).toBe(TRADE.address); expect(new Set(STOCKS.map((s) => s.pool)).size).toBe(STOCKS.length);
  expect(sharesRelease(RELEASE.current).address).toBe(SHARES.address); expect(sharesRelease(RELEASE.current, 2).address).toBe(SHARES_NEXT); for (const f of ['pool', 'token', 'symbol'] as const) expect(new Set(SHARE_STOCKS.map((s) => s[f].toLowerCase())).size).toBe(SHARE_STOCKS.length); for (const s of STOCKS) expect(SHARE_STOCKS).toContainEqual(expect.objectContaining({ token: s.token, pool: s.pool }));
});

it('starts new books for new contracts, and keeps the old ones', async () => {
  const pg = process.env.TEST_DATABASE_URL, set = (o: Record<string, string>) => { Object.assign(process.env, { NEXT_PUBLIC_ROVIX_CHAIN: '8453', DATABASE_URL: '', NEXT_PUBLIC_ROVIX_PROTOCOL: '', ...o }); resetEnv(); };
  let where: Record<string, string> = { ROVIX_EMBEDDED_DB: mkdtempSync(join(tmpdir(), 'rovix-')) };
  if (pg) { const { default: P } = await import('pg'), c = new P.Client({ connectionString: pg }); await c.connect(); await c.query('drop database if exists rovix_move'); await c.query('create database rovix_move'); await c.end(); const u = new URL(pg); u.pathname = '/rovix_move'; where = { DATABASE_URL: u.href }; }
  set(where); let q = (await db()).query;
  // As the live site has it: the first version's tables, one account, one agent and some history.
  await q("insert into chain_state (key, value) values ($1, 5)", [`cursor:${RELEASE.replaced[0].toLowerCase()}`]); await q("insert into developers (id, wallet) values ('dev_1','0xabc')"); await (await db()).tx((t) => post(t, { type: 'deposit', moves: [[L.vault('0x1'), L.free('0x1'), 5n]] }));
  await closeDb(); set({ ...where, NEXT_PUBLIC_ROVIX_PROTOCOL: RELEASE.replaced[0] }); expect(env().protocol).toBe(RELEASE.current);
  q = (await db()).query;
  expect(await q('select * from developers')).toHaveLength(0); expect(await balance(q, L.vault('0x1'))).toBe(0n); expect(Number((await q('select max(id) as n from migrations'))[0].n)).toBe(MIGRATIONS.length);
  expect(await q('select wallet from rovix_v1.developers')).toEqual([{ wallet: '0xabc' }]); expect((await q("select balance from rovix_v1.ledger_accounts where id = 'vault:0x1'"))[0].balance).toBe(5n);
  // The new books work like the old ones did, rules included.
  await (await db()).tx((t) => post(t, { type: 'deposit', moves: [[L.vault('0x2'), L.free('0x2'), 7n]] })); expect(await balance(q, L.free('0x2'))).toBe(7n); await expect(q('delete from ledger_entries')).rejects.toThrow(/append only/);
  await closeDb(); q = (await db()).query; expect(await balance(q, L.free('0x2'))).toBe(7n); // And it happens once.
  // The second version's books go the same way, beside the first's.
  await q('insert into chain_state (key, value) values ($1, 5)', [`cursor:${RELEASE.replaced[1].toLowerCase()}`]); await closeDb(); set({ ...where, NEXT_PUBLIC_ROVIX_PROTOCOL: RELEASE.replaced[1] }); q = (await db()).query;
  expect(await balance(q, L.free('0x2'))).toBe(0n); expect((await q("select balance from rovix_v2.ledger_accounts where id = 'vault:0x2'"))[0].balance).toBe(7n); expect((await q("select balance from rovix_v1.ledger_accounts where id = 'vault:0x1'"))[0].balance).toBe(5n);
}, 60_000);
