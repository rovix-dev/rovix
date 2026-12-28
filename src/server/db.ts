import { mkdirSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { MIGRATIONS } from './schema';
import { env } from './env';
import { RELEASE } from '@/lib/network';

/** One small interface over Postgres, with an embedded Postgres for local work. */
export type Row = Record<string, any>;
export type Query = <T extends Row = Row>(sql: string, params?: unknown[]) => Promise<T[]>;
export interface Db { query: Query; tx<T>(fn: (q: Query) => Promise<T>): Promise<T>; close(): Promise<void> }

const INT8 = 20;

async function openPg(url: string): Promise<Db> {
  const { default: pg } = await import('pg');
  const types = { getTypeParser: (oid: number, format?: any) => (oid === INT8 ? BigInt : pg.types.getTypeParser(oid, format)) } as any;
  const local = /@(localhost|127\.0\.0\.1)|^\w+:\/\/\/|host=\//.test(url);
  const pool = new pg.Pool({ connectionString: url, max: 5, types, idleTimeoutMillis: 10_000, connectionTimeoutMillis: 10_000, ...(local || /sslmode=/.test(url) ? {} : { ssl: true }) });
  pool.on('error', (e) => console.error('database connection lost:', e.message));
  return {
    query: async (sql, params) => (await pool.query(sql, params as any[])).rows as any,
    async tx(fn) {
      for (let attempt = 0; ; attempt++) {
        const client = await pool.connect();
        try {
          await client.query('begin');
          const out = await fn(async (sql, params) => (await client.query(sql, params as any[])).rows as any);
          await client.query('commit');
          return out;
        } catch (e: any) {
          await client.query('rollback').catch(() => {});
          // Deadlocks and serialization failures are safe to run again.
          if (attempt < 3 && (e?.code === '40P01' || e?.code === '40001')) continue;
          throw e;
        } finally { client.release(); }
      }
    },
    close: () => pool.end(),
  };
}

async function openEmbedded(dir: string | undefined): Promise<Db> {
  const { PGlite } = await import('@electric-sql/pglite');
  if (dir) mkdirSync(dir, { recursive: true });
  const lite = await PGlite.create({ dataDir: dir, parsers: { [INT8]: (v: string) => BigInt(v) } });
  const run = (c: { query: any; exec: any }): Query => async (sql, params) => (params ? (await c.query(sql, params)).rows : ((await c.exec(sql)).at(-1)?.rows ?? []));
  return { query: run(lite), tx: (fn) => lite.transaction((t: any) => fn(run(t))) as any, close: () => lite.close() };
}

async function migrate(d: Db) {
  // Nearly always up to date already. One question, not a lock, on every cold start.
  const now = await d.query('select max(id) as n from migrations').catch(() => []);
  if (Number(now[0]?.n ?? 0) >= MIGRATIONS.length) return;
  await d.query('create table if not exists migrations (id int primary key, applied_at timestamptz not null default now())');
  await d.tx(async (q) => {
    await q('lock table migrations in exclusive mode');
    const [{ n }] = await q('select coalesce(max(id), 0)::int as n from migrations');
    for (let i = n; i < MIGRATIONS.length; i++) { await q(MIGRATIONS[i]); await q('insert into migrations (id) values ($1)', [i + 1]); }
  });
}

/**
 * The ledger of the contracts this version replaced is kept, out of the way, in a schema of
 * its own. The new contracts start with empty books, because every balance on them is new.
 */
async function setAside(d: Db) {
  const { protocol } = env();
  if (protocol?.toLowerCase() !== RELEASE.current.toLowerCase()) return;
  for (const [i, was] of RELEASE.replaced.entries()) await putAway(d, was, `rovix_v${i + 1}`);
}
async function putAway(d: Db, was: string, to: string) {
  const old = `cursor:${was.toLowerCase()}`, seen = async (q: Query) => (await q('select 1 from chain_state where key = $1', [old])).length > 0;
  if (!(await seen(d.query).catch(() => false))) return;
  await d.tx(async (q) => {
    await q('lock table migrations in access exclusive mode');
    if (!(await seen(q))) return;
    await q(`create schema if not exists ${to}`);
    for (const { t } of await q("select tablename as t from pg_tables where schemaname = current_schema()")) await q(`alter table "${t}" set schema ${to}`);
    for (const { f } of await q("select p.oid::regprocedure::text as f from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = current_schema() and p.proname like 'ledger\\_%'")) await q(`alter function ${f} set schema ${to}`);
  }).catch(async (e) => { if (await seen(d.query).catch(() => false)) throw e; }); // Another request got there first.
}

const g = globalThis as unknown as { __rovixDb?: Promise<Db> };
export function db(): Promise<Db> {
  return (g.__rovixDb ??= (async () => {
    const url = env().databaseUrl;
    if (!url && process.env.NODE_ENV === 'production' && !process.env.ROVIX_EMBEDDED_DB) throw new NotReady();
    const d = url === 'memory:' ? await openEmbedded(undefined) : url ? await openPg(url) : await openEmbedded(process.env.ROVIX_EMBEDDED_DB || '.data/db');
    await setAside(d);
    await migrate(d);
    // One database, one deployment. Balances from another set of contracts must never mix in.
    const { protocol } = env();
    if (protocol && (await d.query("select 1 from chain_state where key like 'cursor:%' and key <> $1", [`cursor:${protocol.toLowerCase()}`])).length) { await d.close(); throw new WrongDatabase(); }
    return d;
  })().catch((e) => { g.__rovixDb = undefined; throw e; }));
}
export async function closeDb() { const d = await g.__rovixDb; g.__rovixDb = undefined; await d?.close(); }
export class WrongDatabase extends Error { constructor() { super('This database holds the ledger of different contracts. Give each deployment its own empty database.'); } }
export class NotReady extends Error { constructor() { super('No database is configured'); } }

const ALPHABET = '0123456789abcdefghjkmnpqrstvwxyz';
export const newId = (prefix: string, length = 20) => `${prefix}_${Array.from(randomBytes(length), (b) => ALPHABET[b & 31]).join('')}`;

/**
 * Run `fn` if no other process holds the lease. A lease in a table works through
 * connection poolers, where advisory locks do not. Returns undefined when busy.
 */
export async function withLease<T>(name: string, seconds: number, fn: () => Promise<T>): Promise<T | undefined> {
  const d = await db(), holder = newId('l');
  const got = await d.query(
    `insert into leases (name, holder, until) values ($1, $2, now() + make_interval(secs => $3))
     on conflict (name) do update set holder = excluded.holder, until = excluded.until where leases.until < now() returning holder`, [name, holder, seconds]);
  if (!got.length) return undefined;
  // Kept for as long as the work goes on, so nobody else starts the same thing halfway through.
  const beat = setInterval(() => void d.query('update leases set until = now() + make_interval(secs => $3) where name = $1 and holder = $2', [name, holder, seconds]).catch(() => {}), (seconds * 1000) / 4); (beat as any).unref?.();
  try { return await fn(); } finally { clearInterval(beat); await d.query('delete from leases where name = $1 and holder = $2', [name, holder]); }
}
