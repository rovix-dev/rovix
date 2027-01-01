import { formatUnits, getAddress, isAddress, isHash, parseAbi, parseEventLogs, type Hex } from 'viem';
import { z } from 'zod';
import { RovixProtocolAbi, RovixReserveAbi, RovixRevenueAbi, RovixSettlementAbi } from '@contracts/abi';
import { CATEGORIES } from '@/lib/policy';
import { SHARE_STOCKS } from '@/lib/network';
import { SESSION_COOKIE, accountFor, audit, createApiKey, endSession, finishSignIn, keyDeveloper, linkedAgent, rateLimit, sessionDeveloper, signedAgent, startSignIn } from './auth';
import { NotDeployed, getContracts, lower, operator, protocolAddress, pub, receiptSigner, ownConnection } from './chain';
import { NotReady, WrongDatabase, db, newId, type Row } from './db';
import { env, missingSetup } from './env';
import { ApiError, notFound } from './errors';
import { adminView, isAdmin, problems, settle } from './watch';
import { fromHere, originOf, ownOrigin } from './origin';
import { aiFee } from '@/lib/token';
import { holdingOf, standardFeeBps } from './fees';
import { L, balance, post } from './ledger';
import { callView, createAgentKey, modelKeyWorks, modelsReady, settleUsed } from './models';
import { NAMES, ownerMayUseStocks, requireOffered, stocksOffered, stocksOverview } from './stocks';
import { listedShares, olderVaults, shareOffer, sharesOpen, sharesOverview } from './shares';
import { candidates, coinsOf, extras, pairsView } from './quadra';
import { authorize, changeOf, collectCredits, countAdded, quote, returnChange, topUps, waitForPayment } from './payments';
import { receiptWithProof } from './receipts';
import { PURCHASE_SELECT, notePurchase, purchaseView } from './own';
import { link, publicAgent, registration, statement } from './identity';
import { changeDesk, checkDesk, deskOf, deskOfAgent, history, openDesk, linkDesk, order, overviewOf, publicDesk, quoteOrder, soldByOwner, test } from './trading';
import { marketOf } from '@/lib/trading';
import { earnView } from './earn';
import { clientFor, newKey } from './hosted';
import { approve, connections, describe, disconnect, payAs } from './oauth';
import { reconcileAccount, reconcileReserve } from './reconcile';
import { eventsReadable, sync, syncTo } from './sync';
import { RovixError } from '@rovix/sdk';
import { PAYMENT_SELECT, agentViews, overview, paymentView } from './views';

interface Ctx { req: Request; url: URL; params: string[]; body: string; dev?: Row; agent?: Row; account?: Row; ip: string; origin: string; cookies: string[] }
type Auth = 'public' | 'session' | 'read' | 'provider' | 'agent';
type Handler = (c: Ctx) => Promise<unknown>;
const routes: { method: string; parts: string[]; auth: Auth; run: Handler }[] = [];
const on = (method: string, path: string, auth: Auth, run: Handler) => routes.push({ method, parts: path.split('/').filter(Boolean), auth, run });

const json = (v: unknown, status = 200, headers: HeadersInit = {}) =>
  new Response(JSON.stringify(v, (_, x) => (typeof x === 'bigint' ? x.toString() : x)), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store', ...headers } });

function read<T extends z.ZodType>(c: Ctx, schema: T): z.infer<T> {
  let raw: unknown;
  try { raw = c.body ? JSON.parse(c.body) : {}; } catch { throw new ApiError(400, 'invalid_json', 'The request body is not valid JSON.'); }
  const r = schema.safeParse(raw);
  if (!r.success) { const i = r.error.issues[0]; throw new ApiError(400, 'invalid_request', `${i.path.length ? `${i.path.join('.')}: ` : ''}${i.message}`); }
  return r.data;
}
const amount = z.string().regex(/^[1-9]\d{0,17}$/, 'Send a whole number of USDC base units as text. "1000000" is $1.');
const address = z.string().refine((v) => isAddress(v, { strict: false }), 'This is not a valid address.');
const bytes32 = z.string().regex(/^0x[0-9a-fA-F]{64}$/, 'This must be 32 bytes of hex.');
const hex = z.string().regex(/^0x[0-9a-fA-F]+$/, 'This must be hex.').max(8192);
const text = (max: number) => z.string().trim().max(max);

async function accountOf(dev: Row): Promise<Row> {
  const a = await accountFor(dev);
  if (!a) throw new ApiError(409, 'no_account', 'Open a Rovix account first.');
  return a;
}
const accountView = (a: Row) => ({ address: getAddress(a.address), owner: getAddress(a.owner), frozen: a.frozen, hold: a.hold, openedTx: a.opened_tx, reconciledAt: a.reconciled_at, createdAt: a.created_at });

// ------------------------------------------------------------------ status

/** Asks the chain several things, and anyone may ask it, so on a real network one answer is good for a few seconds. */
let healthy: { at: number; value: Promise<Record<string, unknown>> } | undefined;
on('GET', '/health', 'public', () => {
  if (healthy && env().network.id !== 31337 && Date.now() - healthy.at < 10_000) return healthy.value;
  healthy = { at: Date.now(), value: health() }; healthy.value.catch(() => { healthy = undefined; }); return healthy.value;
});
const health = async () => {
  const missing = missingSetup(), { network, protocol, token } = env();
  const out: Record<string, unknown> = { ok: missing.length === 0, missing, network: { id: network.id, name: network.name, testnet: network.testnet, explorer: network.explorer }, protocol, token: token?.address ?? null, models: await modelsReady(), modelKey: env().models ? { true: 'accepted', false: 'not recognised', null: 'not checked' }[String(modelKeyWorks())] : 'not set' };
  if (protocol) {
    try {
      const c = await getContracts();
      const earn = env().earn?.address, trade = env().trade?.address; out.contracts = { usdc: c.usdc, settlement: c.settlement, reserve: c.reserve, revenue: c.revenue, stocks: c.stocks, shares: env().shares?.address ?? null, earn: earn && ((await pub().getCode({ address: earn })) ?? '0x').length > 2 ? earn : null, trade: trade && ((await pub().getCode({ address: trade })) ?? '0x').length > 2 ? trade : null };
      if (env().operatorKey) {
        const [gas, allowed, paused] = await Promise.all([pub().getBalance({ address: operator().address }), pub().readContract({ address: c.settlement, abi: RovixSettlementAbi, functionName: 'isOperator', args: [operator().address] }), pub().readContract({ address: protocolAddress(), abi: RovixProtocolAbi, functionName: 'paused' })]);
        out.operator = { address: operator().address, allowed, low: gas < 200_000_000_000_000n };
        out.paused = paused;
        // Where this runs and how far away its database is. The two should be neighbours.
        const began = performance.now(); await (await db()).query('select 1'); const first = performance.now(); await (await db()).query('select 1');
        out.speed = { region: process.env.VERCEL_REGION ?? null, databaseMs: Math.round(performance.now() - first), firstMs: Math.round(first - began) };
        out.receiptSigner = receiptSigner().address;
        if (!events || Date.now() - events.at > 60_000) events = { at: Date.now(), ok: await eventsReadable(), connection: await ownConnection() };
        out.events = events.ok; out.connection = events.connection;
        out.problems = (await problems()).map((p) => p.code);
        out.ok = missing.length === 0 && allowed && gas > 0n && !paused && events.ok;
      }
    } catch (e) { out.ok = false; out.chainError = 'The network could not be reached.'; console.error('health:', (e as Error).message); }
  }
  return out;
};

let events: { at: number; ok: boolean; connection: string } | undefined;
let transparency: { at: number; value: unknown } | undefined;
on('GET', '/transparency', 'public', async () => {
  if (transparency && Date.now() - transparency.at < 8_000) return transparency.value;
  const c = await getContracts(), d = await db();
  const rev = (functionName: any) => pub().readContract({ address: c.revenue, abi: RovixRevenueAbi, functionName }) as Promise<bigint>;
  const [backing, unsplit, buybackShare, liquidityShare, deducted, toBuyback, toLiquidity, batches] = await Promise.all([
    pub().readContract({ address: c.reserve, abi: RovixReserveAbi, functionName: 'backing' }), rev('unsplit'), rev('buybackShare'), rev('liquidityShare'), rev('totalDeducted'), rev('totalToBuyback'), rev('totalToLiquidity'),
    pub().readContract({ address: c.settlement, abi: RovixSettlementAbi, functionName: 'receiptBatches' })]);
  const inc = Object.fromEntries((await d.query("select id, abs(balance) as v from ledger_accounts where id like 'income:%'")).map((r) => [r.id.slice(7), r.v as bigint]));
  const [n] = await d.query("select count(*) filter (where status in ('settled','accepted'))::int as payments, coalesce(sum(amount) filter (where status in ('settled','accepted')), 0)::text as volume, (select count(*) from agents)::int as agents from payments where rail <> 'models'");
  const income = { payments: inc.payments ?? 0n, redemptions: inc.redemptions ?? 0n, models: inc.models ?? 0n };
  const total = income.payments + income.redemptions + income.models, other = inc.other ?? 0n;
  const value = {
    network: env().network.name, testnet: env().network.testnet, contracts: { protocol: protocolAddress(), reserve: c.reserve, revenue: c.revenue, settlement: c.settlement },
    reserve: { held: backing[0], owed: backing[1] }, revenue: { total, ...income, deducted, net: total + other - deducted, waitingToSplit: unsplit, buybackWaiting: buybackShare, liquidityWaiting: liquidityShare, sentToBuyback: toBuyback, sentToLiquidity: toLiquidity },
    activity: { payments: n.payments, volume: BigInt(n.volume), agents: n.agents }, receiptBatches: batches, tokenLive: !!env().token, at: new Date(),
  };
  transparency = { at: Date.now(), value };
  return value;
});

on('GET', '/services', 'public', async (c) => {
  const cat = c.url.searchParams.get('category');
  const rows = await (await db()).query(`select s.*, p.name as provider, p.website, p.payout from services s join providers p on p.id = s.provider_id where s.listed and s.active and ($1::text is null or s.category = $1) order by s.created_at desc limit 200`, [cat]);
  return { services: rows.map((s) => ({ ...serviceView(s), provider: s.provider, website: s.website, payee: getAddress(s.payout) })) };
});

// ------------------------------------------------------------------ sign in

on('POST', '/auth/start', 'public', async (c) => ({ message: await startSignIn(read(c, z.object({ address })).address, c.origin) }));
on('POST', '/auth/finish', 'public', async (c) => {
  const b = read(c, z.object({ message: z.string().max(4000), signature: hex }));
  const { token, maxAge } = await finishSignIn(b.message, b.signature as Hex, c.origin);
  c.cookies.push(`${SESSION_COOKIE}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${c.origin.startsWith('https:') ? '; Secure' : ''}`);
  return { ok: true };
});
on('POST', '/auth/end', 'public', async (c) => {
  const t = cookie(c.req); if (t) await endSession(t);
  c.cookies.push(`${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`);
  return { ok: true };
});
const me = async (dev: Row) => {
  const d = await db(), [a, [p]] = await Promise.all([accountFor(dev), d.query('select * from providers where developer_id = $1', [dev.id])]);
  return { wallet: getAddress(dev.wallet), account: a ? accountView(a) : null, provider: p ? providerView(p) : null };
};
on('GET', '/me', 'session', (c) => me(c.dev!));
/** Everything the console needs to open, in one answer, from our own records only, so it never waits for the network. Being signed out is an answer, not an error. */
on('GET', '/session', 'public', async (c) => {
  const missing = missingSetup(), { network, protocol } = env(), base = { missing, protocol, models: !!env().models, modelFeeBps: env().models?.feeBps ?? null, stocks: stocksOffered(c.req.headers.get('x-vercel-ip-country')), registry: env().registries?.identity ?? null, earn: env().earn?.address ?? null, trade: env().trade?.address ?? null, contracts: { usdc: network.usdc ?? (protocol ? (await getContracts()).usdc : null) }, me: null, account: null };
  if (missing.length) return base;
  const dev = await sessionDeveloper(cookie(c.req)); if (!dev) return base;
  // Remembered for when their agent asks from a server somewhere else.
  const where = c.req.headers.get('x-vercel-ip-country'); if (where && dev.stocks !== stocksOffered(where)) await (await db()).query('update developers set stocks = $2 where id = $1', [dev.id, stocksOffered(where)]);
  const who = await me(dev);
  return { ...base, admin: await isAdmin(dev.wallet).catch(() => false), me: who, account: who.account ? await account(dev) : null };
});

// ------------------------------------------------------------------ account

const account = async (dev: Row) => {
  const a = await accountOf(dev), d = await db(), [standard, holding, view] = await Promise.all([standardFeeBps(), holdingOf(d.query, a.owner), overview(a.address)]), feeBps = holding?.bps ?? standard;
  return { account: accountView(a), feeBps, modelFeeBps: env().models ? aiFee(env().models!.feeBps, feeBps, standard) : null, holding, ...view };
};
on('GET', '/account', 'read', (c) => account(c.dev!));

/** Called after the owner signs something in their wallet, and when the console opens. */
on('POST', '/account/sync', 'session', async (c) => {
  await rateLimit(`sync:${c.dev!.id}`, 120, 60);
  const { txHash } = read(c, z.object({ txHash: z.string().refine((v) => isHash(v), 'This is not a transaction hash.').optional() }));
  let result;
  if (txHash) {
    const r = await pub().waitForTransactionReceipt({ hash: txHash as Hex, timeout: 30_000 }).catch(() => null);
    if (!r) throw new ApiError(504, 'not_confirmed', 'The network has not confirmed this transaction yet. It will show up here once it does.');
    if (r.status !== 'success') throw new ApiError(409, 'transaction_failed', 'The network rejected this transaction. Nothing changed.');
    result = await syncTo(r.blockNumber);
    transparency = undefined; // The totals just changed.
  } else result = await sync();
  const [a] = await (await db()).query('select *, reconciled_at is null or reconciled_at < now() - interval \'60 seconds\' as due from accounts where developer_id = $1 and owner = $2', [c.dev!.id, c.dev!.wallet]);
  const rec = a && (txHash || a.due) && result.behind < 250n ? await reconcileAccount(a.address) : null;
  // Stock that was just added is counted in now, while its price is the one the owner saw. If that fails, it is done later.
  if (a && txHash) await countAdded(a.address).catch((e) => console.error('counting added stock:', e));
  return { behind: result.behind, account: a ? getAddress(a.address) : null, reconciled: rec ? rec.ok : null };
});

on('GET', '/account/reconciliation', 'read', async (c) => {
  const a = await accountOf(c.dev!);
  const [r] = await (await db()).query('select * from reconciliations where scope = $1 order by id desc limit 1', [a.address]);
  return r ? { ok: r.ok, block: r.block, checks: r.detail, at: r.created_at } : { ok: null };
});

const MONEY_TYPES = ['deposit', 'withdrawal', 'credit_issue', 'credit_redemption', 'credit_allocation', 'credit_release', 'allocation'];
on('GET', '/account/money', 'read', async (c) => {
  const a = await accountOf(c.dev!), kinds = (c.url.searchParams.get('type') ?? '').split(',').filter((t) => MONEY_TYPES.includes(t));
  const rows = await (await db()).query(
    `select e.id, e.type, e.agent_id, g.name as agent_name, e.tx_hash, e.memo, e.created_at, (select sum(amount) from ledger_lines where entry_id = e.id and amount > 0)::text as gross,
      (select sum(amount) from ledger_lines where entry_id = e.id and ledger_account = 'vault:' || e.account)::text as vault, (select -sum(amount) from ledger_lines where entry_id = e.id and ledger_account like 'income:%')::text as fee,
      (select sum(amount) from ledger_lines where entry_id = e.id and ledger_account = 'free:' || e.account)::text as to_agent
     from ledger_entries e left join agents g on g.id = e.agent_id where e.account = $1 and e.type = any($2) order by e.id desc limit 200`, [a.address, kinds.length ? kinds : MONEY_TYPES]);
  return { entries: rows.map((r) => ({ id: r.id, type: r.type, agentId: r.agent_id, agentName: r.agent_name, amount: r.type === 'allocation' ? BigInt(r.to_agent ?? -BigInt(r.gross)) : r.type === 'credit_redemption' ? BigInt(r.vault ?? 0) + BigInt(r.fee ?? 0) : r.type === 'credit_issue' ? -BigInt(r.vault) : BigInt(r.gross), received: r.type === 'credit_redemption' ? BigInt(r.vault ?? 0) : null, fee: r.fee ? BigInt(r.fee) : 0n, counterparty: r.memo, txHash: r.tx_hash, createdAt: r.created_at })) };
});

on('GET', '/account/ledger', 'read', async (c) => {
  const a = await accountOf(c.dev!), before = c.url.searchParams.get('before'), payment = c.url.searchParams.get('payment');
  const rows = await (await db()).query(
    `select e.*, (select json_agg(json_build_object('account', l.ledger_account, 'amount', l.amount::text) order by l.amount desc) from ledger_lines l where l.entry_id = e.id) as lines
     from ledger_entries e where e.account = $1 and ($2::bigint is null or e.id < $2) and ($3::text is null or e.payment_id = $3) order by e.id desc limit 50`, [a.address, before && /^\d+$/.test(before) ? before : null, payment]);
  return { entries: rows.map((e) => ({ id: e.id, type: e.type, agentId: e.agent_id, paymentId: e.payment_id, txHash: e.tx_hash, createdAt: e.created_at, lines: e.lines })) };
});

// ------------------------------------------------------------------ agents

on('GET', '/agents', 'read', async (c) => ({ agents: await agentViews((await accountOf(c.dev!)).address) }));
on('GET', '/agents/:id', 'read', async (c) => {
  const [a] = await agentViews((await accountOf(c.dev!)).address, c.params[0]);
  if (!a) throw notFound('That agent');
  return { agent: a };
});
on('PATCH', '/agents/:id', 'session', async (c) => {
  const a = await accountOf(c.dev!), d = await db();
  const b = read(c, z.object({ name: text(40).min(1, 'Give the agent a name.').optional(), purpose: text(140).optional(), categories: z.array(z.enum(CATEGORIES)).max(CATEGORIES.length).nullable().optional(), held: z.boolean().optional() }));
  const [g] = await d.query('select * from agents where id = $1 and account = $2', [c.params[0], a.address]);
  if (!g) throw notFound('That agent');
  await d.query('update agents set name = coalesce($2, name), purpose = coalesce($3, purpose), categories = case when $4 then $5::text[] else categories end, held = coalesce($6, held) where id = $1',
    [g.id, b.name ?? null, b.purpose ?? null, b.categories !== undefined, b.categories?.length ? b.categories : null, b.held ?? null]);
  await audit(d.query, c.dev!.id, c.dev!.wallet, b.held === undefined ? 'agent_updated' : b.held ? 'agent_held' : 'agent_hold_lifted', { agent: g.id, ...b });
  return { agent: (await agentViews(a.address, g.id))[0] };
});

// ------------------------------------------------------------------ public identities

/** The owner registered this agent in the ERC-8004 registry from their own wallet. This remembers which one it is. */
on('POST', '/agents/:id/identity', 'session', async (c) => {
  const a = await accountOf(c.dev!), d = await db(), [g] = await d.query('select * from agents where id = $1 and account = $2', [c.params[0], a.address]);
  if (!g) throw notFound('That agent');
  const b = read(c, z.object({ txHash: bytes32 })), number = await link(g, a.owner, c.origin, b.txHash as Hex);
  await audit(d.query, c.dev!.id, c.dev!.wallet, 'identity_registered', { agent: g.id, number: number.toString() });
  return { number };
});
on('GET', '/identities/:id', 'public', (c) => registration(c.origin, c.params[0]));
on('GET', '/identities/:id/record', 'public', (c) => publicAgent(c.params[0]));
on('GET', '/statements/:id', 'public', async (c) => new Response(await statement(c.params[0]), { headers: { 'content-type': 'application/json', 'cache-control': 'public, max-age=3600' } }));

// ------------------------------------------------------------------ connected apps

const ask = z.object({ client_id: text(60), redirect_uri: text(500), code_challenge: text(200), code_challenge_method: text(10).optional(), response_type: text(20).optional(), resource: text(500).optional(), state: text(2000).optional() });
on('POST', '/allow/describe', 'session', (c) => describe(read(c, ask), c.origin));
on('POST', '/allow', 'session', async (c) => { const { agentId, ...a } = read(c, ask.extend({ agentId: text(40).nullable().default(null) })), to = await approve(c.dev!, a, c.origin, agentId); await audit((await db()).query, c.dev!.id, c.dev!.wallet, 'app_connected', { agent: agentId }); return { to }; });
on('GET', '/connections', 'session', async (c) => ({ connections: await connections(c.dev!) }));
on('PATCH', '/connections/:id', 'session', async (c) => { const { agentId } = read(c, z.object({ agentId: text(40).nullable() })); if (!(await payAs(c.dev!, c.params[0], agentId))) throw notFound('That app'); await audit((await db()).query, c.dev!.id, c.dev!.wallet, 'app_pays_as', { agent: agentId }); return { ok: true }; });
/** An address for an agent whose key Rovix keeps, so that it can run in an app with nowhere to keep one. */
on('POST', '/hosted-keys', 'session', async (c) => { await accountOf(c.dev!); return newKey(c.dev!); });
/** What such an agent has left over, sent back by its owner. */
on('POST', '/agents/:id/change', 'session', async (c) => (await clientFor(c.dev!, c.params[0], c.origin)).returnChange().catch((e) => { throw e instanceof RovixError ? new ApiError(400, e.code, e.message) : e; }));
on('DELETE', '/connections/:id', 'session', async (c) => { if (!(await disconnect(c.dev!, c.params[0]))) throw notFound('That app'); await audit((await db()).query, c.dev!.id, c.dev!.wallet, 'app_disconnected', {}); return { ok: true }; });

// ------------------------------------------------------------------ payments

const newest = <T extends { createdAt: Date }>(xs: T[]) => xs.sort((x, y) => +y.createdAt - +x.createdAt);
on('GET', '/payments', 'read', async (c) => {
  const a = await accountOf(c.dev!), s = c.url.searchParams, before = s.get('before');
  const d = await db(), status = s.get('status') || null, limit = Math.min(Number(s.get('limit')) || 50, 100), at = [a.address, s.get('agent') || null, before && !Number.isNaN(Date.parse(before)) ? before : null, limit];
  const rows = await d.query(`${PAYMENT_SELECT} where p.account = $1 and ($2::text is null or p.agent_id = $2) and ($3::timestamptz is null or p.created_at < $3) and ($5::text is null or p.status = $5) order by p.created_at desc, p.id limit $4`, [...at, status]);
  const own = status && status !== 'settled' ? [] : await d.query(`${PURCHASE_SELECT} where u.account = $1 and ($2::text is null or u.agent_id = $2) and ($3::timestamptz is null or u.created_at < $3) order by u.created_at desc, u.id limit $4`, at);
  return { payments: newest([...rows.map(paymentView), ...own.map(purchaseView)]).slice(0, limit) };
});
on('GET', '/payments/export', 'read', async (c) => {
  const a = await accountOf(c.dev!);
  const d = await db(), rows = newest([...(await d.query(`${PAYMENT_SELECT} where p.account = $1 order by p.created_at desc limit 10000`, [a.address])).map(paymentView), ...(await d.query(`${PURCHASE_SELECT} where u.account = $1 order by u.created_at desc limit 10000`, [a.address])).map(purchaseView)]);
  // A leading quote stops spreadsheets from running text that looks like a formula.
  const cell = (v: unknown) => { const t = String(v ?? ''); return `"${(/^[=+\-@\t\r]/.test(t) ? `'${t}` : t).replace(/"/g, '""')}"`; };
  const lines = rows.map((p) => [p.id, p.createdAt.toISOString(), p.agentName, p.payee, p.topUp ? 'Top-up of its own wallet' : p.serviceName ?? p.payeeName, p.category, p.rail, p.status, formatUnits(p.amount, 6), formatUnits(p.fee, 6), formatUnits(p.refunded, 6), p.txHash, p.receiptId].map(cell).join(','));
  return new Response(['id,date,agent,payee,service,category,paid from,status,amount usdc,fee usdc,refunded usdc,transaction,receipt', ...lines].join('\n'), { headers: { 'content-type': 'text/csv; charset=utf-8', 'content-disposition': 'attachment; filename="rovix-payments.csv"', 'cache-control': 'no-store' } });
});

const usesStock = (rail: string) => rail === 'stock' || rail === 'shares';
const target = { rail: z.enum(['account', 'credits', 'stock', 'shares']).default('account'), stock: z.string().max(42).optional(), stocks: z.array(z.string().max(42)).max(20).optional(), inStock: z.boolean().optional(), requestId: z.string().max(40).optional(), payee: address.optional(), amount: amount.optional(), ref: bytes32.optional() };
on('POST', '/quotes', 'agent', async (c) => { const b = read(c, z.object(target)); if (usesStock(b.rail)) await ownerMayUseStocks(c.agent!.account); return quote(c.agent!, b); });
on('POST', '/payments', 'agent', async (c) => {
  const b = read(c, z.object({ ...target, maxFee: z.string().regex(/^\d{1,18}$/).optional(), maxIn: z.string().regex(/^\d{1,40}$/).optional(), nonce: z.string().regex(/^\d{1,78}$/).optional(), deadline: z.number().int().optional(), voucher: z.object({ amount, fee: z.string().regex(/^\d{1,18}$/) }).optional(), signature: hex, idempotencyKey: z.string().min(1).max(100).optional(), wait: z.boolean().default(true) }));
  if (usesStock(b.rail)) await ownerMayUseStocks(c.agent!.account);
  const { payment, repeated } = await authorize(c.agent!.id, b as any);
  if (b.wait && ['authorized', 'submitted'].includes(payment.status)) await waitForPayment(payment.id, 20_000);
  return { payment: await onePayment(payment.id), repeated };
});
on('GET', '/payments/:id', 'read', async (c) => {
  const a = await accountOf(c.dev!), p = await onePayment(c.params[0], a.address);
  return { payment: p };
});
async function onePayment(id: string, account?: string) {
  const d = await db(), [p] = await d.query(`${PAYMENT_SELECT} where p.id = $1 and ($2::text is null or p.account = $2)`, [id, account ?? null]);
  if (!p) throw notFound('That payment');
  const receipt = p.receipt_id ? (await receiptWithProof(d.query, p.receipt_id))?.receipt : null;
  return { ...paymentView(p), receipt };
}

// ------------------------------------------------------------------ AI models and stocks

/** A key that can only spend on AI models, inside this agent's limits. Making one replaces the last. */
on('POST', '/agents/:id/ai-key', 'session', async (c) => {
  const a = await accountOf(c.dev!), d = await db(), [g] = await d.query("select * from agents where id = $1 and account = $2 and status <> 'disabled'", [c.params[0], a.address]);
  if (!g) throw notFound('That agent');
  await rateLimit(`aikey:${g.id}`, 20, 3600);
  const k = await d.tx((q) => createAgentKey(q, g, { id: c.dev!.id, name: c.dev!.wallet }));
  return { key: k.secret, baseUrl: `${c.origin}/v1` };
});
/** An agent with its own signing key can make its AI key itself. */
on('POST', '/agent/ai-key', 'agent', async (c) => {
  await rateLimit(`aikey:${c.agent!.id}`, 20, 3600);
  const k = await (await db()).tx((q) => createAgentKey(q, c.agent!, { id: null, name: c.agent!.signer }));
  return { key: k.secret, baseUrl: `${c.origin}/v1` };
});
on('POST', '/ai/settle', 'session', async (c) => { const a = await accountOf(c.dev!); await rateLimit(`settle:${a.address}`, 20, 300); await settleUsed(a.address); return { ok: true }; });
on('GET', '/ai/calls', 'read', async (c) => {
  const a = await accountOf(c.dev!), s = c.url.searchParams, before = s.get('before');
  const rows = await (await db()).query(`select x.*, g.name as agent_name, r.id as receipt_id from ai_calls x join agents g on g.id = x.agent_id left join receipts r on r.payment_id = x.id
    where x.account = $1 and x.status in ('done','written_off') and ($2::text is null or x.agent_id = $2) and ($3::timestamptz is null or x.created_at < $3) order by x.created_at desc, x.id limit $4`, [a.address, s.get('agent') || null, before && !Number.isNaN(Date.parse(before)) ? before : null, Math.min(Number(s.get('limit')) || 50, 100)]);
  return { calls: rows.map(callView) };
});
on('GET', '/stocks', 'read', async (c) => { requireOffered(c.req.headers.get('x-vercel-ip-country')); const a = await accountOf(c.dev!); if (!sharesOpen()) return stocksOverview(a.address); return sharesOverview(a.address); });
/** Every stock pair on Quadra, and which of them can pay a bill here. */
on('GET', '/stocks/pairs', 'public', () => pairsView());
on('GET', '/quadra/coins', 'read', async (c) => {
  requireOffered(c.req.headers.get('x-vercel-ip-country')); await rateLimit(`quadra:${c.dev!.id}`, 20, 60);
  const a = await accountOf(c.dev!), add = c.url.searchParams.get('add') ?? undefined; if (add && !isAddress(add, { strict: false })) throw new ApiError(400, 'invalid_address', 'That is not an address.');
  const s = await sharesOverview(a.address), coins = await coinsOf(a.owner, a.address, add), all = [s.vault, ...(await olderVaults(a.address))]; return { vault: s.vault, opened: s.opened, coins, other: (await Promise.all(all.map(async (vault) => (await extras(vault, coins)).map((x) => ({ ...x, vault }))))).flat() };
});

on('GET', '/earn', 'read', async (c) => { const a = await accountOf(c.dev!); return earnView(a.address, a.owner); });

// Practice trading: live prices, pretend money.
const deskLimits = z.object({ perTrade: amount, daily: amount, slippageBps: z.number().int(), monthlyLossBps: z.number().int() }).transform((l) => ({ ...l, perTrade: BigInt(l.perTrade), daily: BigInt(l.daily) }));
const deskPlan = z.object({ plan: z.enum(['agent', 'steady', 'dips', 'trend']), market: text(12).optional(), cash: amount.transform((v) => BigInt(v)), limits: deskLimits });
const offeredTo = (c: Ctx) => stocksOffered(c.req.headers.get('x-vercel-ip-country'));
on('GET', '/trade', 'read', async (c) => overviewOf((await accountOf(c.dev!)).address, offeredTo(c)));
on('POST', '/trade/desks', 'session', async (c) => { const a = await accountOf(c.dev!), b = read(c, deskPlan.extend({ agentId: text(40) })); checkDesk(b, offeredTo(c)); await rateLimit(`desk:${a.address}`, 30, 3600); return { id: await openDesk(a.address, b) }; });
/** The owner opened a desk with real money from their own wallet. This remembers whose it is and what it does. */
on('POST', '/trade/desks/real', 'session', async (c) => { const a = await accountOf(c.dev!), b = read(c, z.object({ agentId: text(40), plan: z.enum(['agent', 'steady', 'dips', 'trend']), market: text(12).optional(), txHash: bytes32 })); if (!env().trade) throw new ApiError(409, 'not_open', 'Trading with real money is not open here.'); return { id: await linkDesk(a, { ...b, txHash: b.txHash as Hex }, offeredTo(c)) }; });
on('POST', '/trade/desks/:id/sold', 'session', async (c) => { await soldByOwner((await accountOf(c.dev!)).address, c.params[0], read(c, z.object({ txHash: bytes32 })).txHash as Hex); return { ok: true }; });
on('GET', '/trade/desks/:id', 'read', async (c) => deskOf((await accountOf(c.dev!)).address, c.params[0]));
on('PATCH', '/trade/desks/:id', 'session', async (c) => { await changeDesk((await accountOf(c.dev!)).address, c.params[0], read(c, z.object({ frozen: z.boolean().optional(), public: z.boolean().optional(), close: z.boolean().optional(), limits: deskLimits.optional() }))); return { ok: true }; });
on('POST', '/trade/backtest', 'session', async (c) => { await rateLimit(`backtest:${c.dev!.id}`, 60, 600); return test(read(c, deskPlan), offeredTo(c)); });
on('GET', '/trade/public/:id', 'public', (c) => publicDesk(c.params[0]));
on('GET', '/trade/prices/:market', 'public', async (c) => { const m = marketOf(c.params[0]); if (!m) throw notFound('That market'); return { market: m.symbol, closes: await history(m.symbol) }; });
on('GET', '/agent/desk', 'agent', (c) => deskOfAgent(c.agent!.id));
const tradeAsk = z.object({ market: text(12), side: z.enum(['buy', 'sell']), usd: amount.optional(), units: amount.optional() }), whole = z.string().regex(/^\d{1,78}$/).transform((v) => BigInt(v));
const signedTrade = z.object({ market: address, buy: z.boolean(), amount: whole, minOut: whole, nonce: whole, deadline: whole });
const wants = (b: z.infer<typeof tradeAsk>) => ({ market: b.market, side: b.side, usd: b.usd ? BigInt(b.usd) : undefined, units: b.units ? BigInt(b.units) : undefined });
on('POST', '/agent/trades/quote', 'agent', async (c) => quoteOrder(c.agent!, wants(read(c, tradeAsk))));
on('POST', '/agent/trades', 'agent', async (c) => { const b = read(c, tradeAsk.extend({ signed: signedTrade.optional(), signature: hex.optional() })); return order(c.agent!, { ...wants(b), signed: b.signed && { ...b.signed, market: getAddress(b.signed.market) }, signature: b.signature as Hex | undefined }); });

/** The public record. Totals and seals, and the latest receipts without saying whose they are. */
let record: { at: number; value: unknown } | undefined;
on('GET', '/record', 'public', async () => {
  if (record && Date.now() - record.at < 15_000) return record.value;
  const d = await db(), c = await getContracts();
  const [[p], [a], [r], seals, latest, days] = await Promise.all([
    d.query("select count(*)::int as n, coalesce(sum(amount), 0)::text as volume, count(*) filter (where rail in ('stock','shares'))::int as stock, count(distinct agent_id)::int as agents from payments where status in ('settled','accepted') and rail <> 'models'"),
    d.query("select count(*)::int as n, coalesce(sum(price), 0)::text as spent, count(distinct model)::int as models, count(distinct agent_id)::int as agents from ai_calls where status = 'done'"),
    d.query("select count(*)::int as n, count(*) filter (where batch is not null)::int as sealed, count(distinct data->>'agentId' || (data->>'account'))::int as agents from receipts"),
    d.query("select hash, created_at, payload from settlement_txs where kind = 'receipts' and status = 'mined' order by created_at desc limit 24"),
    d.query("select x.data->>'rail' as kind, x.data->>'amount' as amount, x.data->>'fee' as fee, x.batch, coalesce(u.created_at, x.created_at) as at, c.model, p.stock, coalesce(p.payee = p.signer, false) as top_up from receipts x left join ai_calls c on c.id = x.payment_id left join payments p on p.id = x.payment_id left join purchases u on u.id = x.payment_id order by at desc limit 12"),
    d.query("select to_char(date_trunc('day', created_at), 'YYYY-MM-DD') as day, count(*)::int as n from receipts where created_at > now() - interval '30 days' group by 1 order by 1"),
  ]);
  const value = {
    network: env().network.name, settlement: c.settlement, payments: { count: p.n, volume: BigInt(p.volume), fromStocks: p.stock }, ai: { calls: a.n, spent: BigInt(a.spent), models: a.models }, agents: r.agents, receipts: { count: r.n, sealed: r.sealed },
    seals: seals.map((s) => ({ batch: s.payload.batch, count: s.payload.count, root: s.payload.root ?? null, txHash: s.hash, at: s.created_at })),
    latest: latest.map((x) => ({ kind: x.kind, total: BigInt(x.amount) + BigInt(x.fee), model: x.model, topUp: x.top_up, stock: x.stock ? NAMES.get(x.stock) ?? 'Stock' : null, sealed: x.batch !== null, at: x.at })), days, at: new Date(),
  };
  record = { at: Date.now(), value };
  return value;
});

// What an agent can see about itself.
/** An agent that made its own key asks whose it is. Answers only the holder of that key. */
on('GET', '/agent/link', 'public', async (c) => {
  await rateLimit(`link:${c.ip}`, 120, 60);
  const row = await linkedAgent(c.req.headers, c.url.pathname);
  return { account: getAddress(row.account), agentId: row.chain_id_num, name: row.name };
});
on('GET', '/agent', 'agent', async (c) => {
  const [a] = await agentViews(c.agent!.account, c.agent!.id);
  const left = (limit: bigint, spent: bigint) => (limit > spent ? limit - spent : 0n);
  const { usdc } = await getContracts();
  const own = await pub().readContract({ address: usdc, abi: parseAbi(['function balanceOf(address) view returns (uint256)']), functionName: 'balanceOf', args: [getAddress(c.agent!.signer)] }).catch(() => 0n);
  // What a stock could pay for it, in dollars. Selling one has a higher minimum than paying with it directly.
  const stock = sharesOpen() ? await shareOffer((await db()).query, c.agent!, 1n, 0n).then((o) => ({ symbol: o.symbol, worth: o.spendable }), () => null) : null;
  const leftToday = left(a.limits.daily, a.spentToday), leftThisMonth = left(a.limits.monthly, a.spentThisMonth), room = [a.limits.perPayment, leftToday, leftThisMonth].map(BigInt).reduce((x, y) => (x < y ? x : y));
  return { agent: { ...a, stock, ownBalance: own, ...(await topUps((await db()).query, c.agent!, room, a.available, stock?.worth ?? null)), account: getAddress(c.agent!.account), leftToday, leftThisMonth } };
});
on('GET', '/agent/payments', 'agent', async (c) => {
  const d = await db(), id = [c.agent!.id];
  return { payments: newest([...(await d.query(`${PAYMENT_SELECT} where p.agent_id = $1 order by p.created_at desc limit 100`, id)).map(paymentView), ...(await d.query(`${PURCHASE_SELECT} where u.agent_id = $1 order by u.created_at desc limit 100`, id)).map(purchaseView)]).slice(0, 100) };
});
/** An agent says what it bought from its own wallet, so the payment can be shown with a name. Whether it was paid is read from Base. */
on('POST', '/agent/purchases', 'agent', async (c) => {
  const b = read(c, z.object({ payee: address, amount, url: z.url({ protocol: /^https?$/ }).max(2000), txHash: bytes32.optional(), wait: z.boolean().default(false) }));
  return { purchase: await notePurchase(c.agent!, b, b.wait) };
});
on('GET', '/agent/change', 'agent', (c) => changeOf(c.agent!));
on('POST', '/agent/change', 'agent', async (c) => returnChange(c.agent!, read(c, z.object({ value: amount, validAfter: z.string().regex(/^\d{1,12}$/), validBefore: z.string().regex(/^\d{1,12}$/), nonce: bytes32, signature: hex })) as any));
on('GET', '/agent/payments/:id', 'agent', async (c) => {
  const p = await onePayment(c.params[0], c.agent!.account);
  if (p.agentId !== c.agent!.id) throw notFound('That payment');
  if (['authorized', 'submitted'].includes(p.status)) await waitForPayment(p.id, 3_000);
  return { payment: await onePayment(p.id) };
});

// ------------------------------------------------------------------ receipts

on('GET', '/receipts/:id', 'public', async (c) => {
  const r = await receiptWithProof((await db()).query, c.params[0]);
  if (!r) throw notFound('That receipt');
  return { ...r, settlement: (await getContracts()).settlement };
});
/** A provider spends a receipt once, so the same payment cannot buy two deliveries. */
on('POST', '/receipts/:id/consume', 'provider', async (c) => {
  const b = read(c, z.object({ serviceId: z.string().max(40).optional(), quantity: z.union([z.number(), z.string()]).default(1) })), d = await db(), p = await providerOf(c.dev!);
  const [r] = await d.query(`select r.id, pay.service_id, pay.status, pay.refunded, pay.amount, s.provider_id, s.unit_price from receipts r join payments pay on pay.id = r.payment_id left join services s on s.id = pay.service_id where r.id = $1`, [c.params[0]]);
  if (!r || r.provider_id !== p.id || (b.serviceId && r.service_id !== b.serviceId)) throw notFound('A receipt for this service');
  // A receipt for a small order cannot be used to collect a large one.
  if (r.amount < priceOf(r.unit_price, b.quantity)) throw new ApiError(402, 'paid_too_little', 'This receipt does not cover the quantity asked for.');
  if (r.refunded > 0n) throw new ApiError(409, 'refunded', 'This payment was refunded.');
  const [used] = await d.query('update receipts set consumed_at = now(), consumed_by = $2 where id = $1 and consumed_at is null returning data', [r.id, p.id]);
  if (!used) throw new ApiError(409, 'receipt_used', 'This receipt has already been used.');
  return { ok: true, receipt: used.data };
});

// ------------------------------------------------------------------ providers

const providerView = (p: Row) => ({ id: p.id, name: p.name, website: p.website, payout: getAddress(p.payout), createdAt: p.created_at });
const serviceView = (s: Row) => ({ id: s.id, name: s.name, description: s.description, category: s.category, url: s.url, pricing: s.pricing, unitPrice: s.unit_price, unit: s.unit, acceptsCredits: s.accepts_credits, stocks: s.stocks ?? [], listed: s.listed, active: s.active, createdAt: s.created_at });
async function providerOf(dev: Row): Promise<Row> {
  const [p] = await (await db()).query('select * from providers where developer_id = $1', [dev.id]);
  if (!p) throw new ApiError(409, 'not_a_provider', 'Set up a provider profile first.');
  return p;
}
const url = z.string().max(300).refine((v) => { try { return ['https:', 'http:'].includes(new URL(v).protocol); } catch { return false; } }, 'Enter a full web address, starting with https://');

/** Where a seller may be paid: the wallet they sign in with, or their own Rovix account. Anything else could be someone else's. */
const payable = async (dev: Row): Promise<string[]> => { const a = await accountFor(dev); return [dev.wallet, ...(a ? [a.address] : [])]; };
/** A sale is a seller's if it went through one of their services, or straight to an address of theirs. Naming an address is not enough. */
const SALE = `(p.service_id in (select id from services where provider_id = $1) or (p.payee = $2 and $3))`;
const saleArgs = async (dev: Row, p: Row) => [p.id, p.payout, (await payable(dev)).includes(p.payout)];

on('GET', '/provider', 'provider', async (c) => {
  const p = await providerOf(c.dev!), d = await db(), mine = await saleArgs(c.dev!, p);
  const [t] = await d.query(`select count(*) filter (where status in ('settled','accepted'))::int as payments, coalesce(sum(amount - refunded) filter (where status in ('settled','accepted','refunded')), 0)::text as earned, coalesce(sum(refunded), 0)::text as refunded from payments p where ${SALE}`, mine);
  return {
    provider: providerView(p), services: (await d.query('select * from services where provider_id = $1 order by created_at desc', [p.id])).map(serviceView),
    totals: { payments: t.payments, earned: BigInt(t.earned), refunded: BigInt(t.refunded), waiting: mine[2] ? await balance(d.query, L.owed(p.payout)) : 0n },
    payments: (await d.query(`${PAYMENT_SELECT} where ${SALE} and p.status <> 'failed' order by p.created_at desc limit 100`, mine)).map((x) => ({ ...paymentView(x), agentName: `Agent ${x.agent_id.slice(-4)}`, agentId: undefined })),
  };
});
on('PUT', '/provider', 'session', async (c) => {
  const b = read(c, z.object({ name: text(60).min(1, 'Enter a name.'), website: z.union([url, z.literal('')]).optional(), payout: address })), d = await db();
  if (!(await payable(c.dev!)).includes(lower(b.payout))) throw new ApiError(403, 'not_your_address', 'You can be paid at the wallet you signed in with or at your Rovix account. To use another wallet, sign in with that one.');
  await d.query('insert into providers (id, developer_id, name, website, payout) values ($1,$2,$3,$4,$5) on conflict (developer_id) do update set name = excluded.name, website = excluded.website, payout = excluded.payout', [newId('prv'), c.dev!.id, b.name, b.website || null, lower(b.payout)]);
  await audit(d.query, c.dev!.id, c.dev!.wallet, 'provider_saved', b);
  return { provider: providerView(await providerOf(c.dev!)) };
});
const serviceBody = z.object({ name: text(60).min(1, 'Enter a name.'), description: text(280).default(''), category: z.enum(CATEGORIES), url: z.union([url, z.literal('')]).optional(), pricing: z.enum(['fixed', 'metered']), unitPrice: amount, unit: text(24).min(1).default('request'), acceptsCredits: z.boolean().default(true), stocks: z.array(z.string().regex(/^(\*|[A-Za-z0-9.]{1,12})$/, 'Name stocks by their ticker, such as NVDAc.')).max(40).default([]), listed: z.boolean().default(true), active: z.boolean().default(true) });
/** A stock is a security. A seller has to be somewhere it is offered, and can only ask for ones that are listed. */
async function takesStocks(c: Ctx, stocks: string[]) {
  if (!stocks.length) return; requireOffered(c.req.headers.get('x-vercel-ip-country')); if (!c.dev!.stocks) throw new ApiError(451, 'stocks_not_offered', 'Tokenized stocks are not offered where you are.');
  const known = (await listedShares()).map((s) => s.symbol.toLowerCase()), odd = stocks.find((s) => s !== '*' && !known.includes(s.toLowerCase())); if (odd) throw new ApiError(400, 'unknown_stock', `Rovix does not list "${odd}".`);
}
on('POST', '/provider/services', 'provider', async (c) => {
  const p = await providerOf(c.dev!), b = read(c, serviceBody), d = await db(); await takesStocks(c, b.stocks);
  const [s] = await d.query('insert into services (id, provider_id, name, description, category, url, pricing, unit_price, unit, accepts_credits, listed, active, stocks) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) returning *',
    [newId('svc'), p.id, b.name, b.description, b.category, b.url || null, b.pricing, b.unitPrice, b.unit, b.acceptsCredits, b.listed, b.active, b.stocks.length ? b.stocks : null]);
  return { service: serviceView(s) };
});
on('PUT', '/provider/services/:id', 'provider', async (c) => {
  const p = await providerOf(c.dev!), b = read(c, serviceBody); await takesStocks(c, b.stocks);
  const [s] = await (await db()).query('update services set name=$3, description=$4, category=$5, url=$6, pricing=$7, unit_price=$8, unit=$9, accepts_credits=$10, listed=$11, active=$12, stocks=$13 where id=$1 and provider_id=$2 returning *',
    [c.params[0], p.id, b.name, b.description, b.category, b.url || null, b.pricing, b.unitPrice, b.unit, b.acceptsCredits, b.listed, b.active, b.stocks.length ? b.stocks : null]);
  if (!s) throw notFound('That service');
  return { service: serviceView(s) };
});
on('POST', '/provider/collect', 'provider', async (c) => {
  await rateLimit(`collect:${c.dev!.id}`, 6, 60);
  const p = await providerOf(c.dev!); if (!(await payable(c.dev!)).includes(p.payout)) throw new ApiError(403, 'not_your_address', 'Save your seller profile again to choose where you are paid.');
  return { collected: await collectCredits({ payee: p.payout }), waiting: await balance((await db()).query, L.owed(p.payout)) };
});

/** Rounded up to the smallest unit of USDC. */
function priceOf(unitPrice: bigint, quantity: string | number): bigint {
  const m = /^(\d{1,12})(?:\.(\d{1,6}))?$/.exec(String(quantity));
  const micro = m ? BigInt(m[1]) * 1_000_000n + BigInt((m[2] ?? '').padEnd(6, '0')) : 0n;
  if (micro === 0n) throw new ApiError(400, 'invalid_quantity', 'The quantity must be a positive number with at most six decimals.');
  return (unitPrice * micro + 999_999n) / 1_000_000n;
}

on('POST', '/payment-requests', 'provider', async (c) => {
  const p = await providerOf(c.dev!), d = await db();
  const b = read(c, z.object({ serviceId: z.string().max(40), quantity: z.union([z.number(), z.string()]).default(1), memo: text(200).optional(), expiresIn: z.number().int().min(60).max(86_400).default(900) }));
  const [s] = await d.query('select * from services where id = $1 and provider_id = $2 and active', [b.serviceId, p.id]);
  if (!s) throw notFound('An open service with that ID');
  const total = priceOf(s.unit_price, b.quantity);
  if (s.pricing === 'fixed' && total !== s.unit_price) throw new ApiError(400, 'invalid_quantity', 'This service has a fixed price. Leave the quantity out.');
  const [r] = await d.query('insert into payment_requests (id, service_id, quantity, amount, memo, expires_at) values ($1,$2,$3,$4,$5, now() + make_interval(secs => $6)) returning *', [newId('req'), s.id, String(b.quantity), total, b.memo ?? null, b.expiresIn]);
  return { request: await requestView(r.id) };
});
/** What a seller takes, by name. A star stands for every listed one. */
const tickers = async (s: string[] | null): Promise<string[]> => (!s?.length || !sharesOpen() ? [] : (await listedShares()).map((x) => x.symbol).filter((x) => s.includes('*') || s.some((y) => y.toLowerCase() === x.toLowerCase())));
async function requestView(id: string) {
  const [r] = await (await db()).query('select r.*, s.name as service, s.unit, s.accepts_credits, s.stocks, p.name as provider, p.payout, r.expires_at < now() as expired from payment_requests r join services s on s.id = r.service_id join providers p on p.id = s.provider_id where r.id = $1', [id]);
  if (!r) throw notFound('That payment request');
  return { id: r.id, serviceId: r.service_id, service: r.service, provider: r.provider, payee: getAddress(r.payout), quantity: Number(r.quantity), unit: r.unit, amount: r.amount, memo: r.memo, status: r.status === 'open' && r.expired ? 'expired' : r.status, acceptsCredits: r.accepts_credits, stocks: await tickers(r.stocks), paymentId: r.payment_id, expiresAt: r.expires_at, createdAt: r.created_at, network: `eip155:${env().network.id}`, asset: (await getContracts()).usdc };
}
on('GET', '/payment-requests/:id', 'public', async (c) => ({ request: await requestView(c.params[0]) }));

on('POST', '/refunds', 'provider', async (c) => {
  const b = read(c, z.object({ paymentId: z.string().max(40), amount: amount.optional(), txHash: bytes32.optional(), reason: text(200).optional() }));
  const provider = await providerOf(c.dev!), d = await db();
  const [seen] = await d.query(`select p.* from payments p where ${SALE} and p.id = $4`, [...(await saleArgs(c.dev!, provider)), b.paymentId]);
  if (!seen) throw notFound('That payment');
  if (seen.rail !== 'credits') {
    // The money has left Rovix, so a refund is a USDC transfer the provider makes. We confirm it.
    if (!b.txHash) throw new ApiError(400, 'transfer_required', `Send the USDC back to ${getAddress(seen.account)}, then submit the transaction hash.`);
    const r = await pub().getTransactionReceipt({ hash: b.txHash as Hex }).catch(() => null);
    const sent = r?.status === 'success' ? (parseEventLogs({ abi: parseAbi(['event Transfer(address indexed from, address indexed to, uint256 value)']), logs: r.logs.filter((l) => lower(l.address) === lower(usdcCache!)), eventName: 'Transfer' }) as any[]).filter((e) => lower(e.args.from) === seen.payee && lower(e.args.to) === seen.account).reduce((s, e) => s + BigInt(e.args.value), 0n) : 0n;
    if (sent === 0n) throw new ApiError(400, 'transfer_not_found', 'That transaction does not send USDC from your payout address to the customer account.');
    b.amount = sent.toString();
  }
  const refund = await d.tx(async (q) => {
    const [p] = await q('select * from payments where id = $1 for update', [seen.id]);
    if (!['settled', 'accepted'].includes(p.status)) throw new ApiError(409, 'not_refundable', 'Only completed payments can be refunded.');
    const value: bigint = b.amount ? BigInt(b.amount) : BigInt(p.amount) - BigInt(p.refunded);
    if (value <= 0n || value > p.amount - p.refunded) throw new ApiError(400, 'refund_too_large', 'The refund is more than what is left of this payment.');
    let fee: bigint = 0n;
    if (p.rail === 'credits') {
      const [v] = await q('select * from vouchers where account = $1 and signer = $2 and payee = $3 for update', [p.account, p.signer, p.payee]);
      if (p.status !== 'accepted' || v.due_amount - v.claimed_amount < value) throw new ApiError(409, 'already_collected', 'You have already collected this payment, so it cannot be returned as credits.');
      fee = (BigInt(p.fee) * value) / BigInt(p.amount);
      const openFee = BigInt(v.due_fee) - BigInt(v.claimed_fee); if (fee > openFee) fee = openFee;
      await q('update vouchers set due_amount = due_amount - $4, due_fee = due_fee - $5, updated_at = now() where account = $1 and signer = $2 and payee = $3', [p.account, p.signer, p.payee, value, fee]);
      const [first] = await q("select id from ledger_entries where payment_id = $1 and type = 'payment_accepted'", [p.id]), to = L.agentCredits(p.account, p.signer);
      await post(q, { type: 'refund', account: p.account, agentId: p.agent_id, paymentId: p.id, reverses: first?.id, memo: b.reason, moves: [[L.owed(p.payee), to, value], [L.accrued, to, fee]] });
    }
    const all = p.refunded + value === p.amount;
    await q('update payments set refunded = refunded + $2, status = case when $3 then \'refunded\' else status end where id = $1', [p.id, value, all]);
    const [r] = await q('insert into refunds (id, payment_id, amount, fee, tx_hash, reason) values ($1,$2,$3,$4,$5,$6) on conflict (tx_hash) do nothing returning *', [newId('ref'), p.id, value, fee, b.txHash ?? null, b.reason ?? null]);
    if (!r) throw new ApiError(409, 'transfer_already_used', 'That transaction was already used for a refund.');
    return r;
  });
  return { refund: { id: refund.id, paymentId: refund.payment_id, amount: refund.amount, fee: refund.fee, txHash: refund.tx_hash } };
});
let usdcCache: string | undefined;

// ------------------------------------------------------------------ settings

on('GET', '/api-keys', 'session', async (c) => ({ keys: (await (await db()).query('select id, name, hint, scopes, created_at as "createdAt", last_used_at as "lastUsedAt" from api_keys where developer_id = $1 and revoked_at is null order by created_at desc', [c.dev!.id])) }));
on('POST', '/api-keys', 'session', async (c) => {
  const b = read(c, z.object({ name: text(40).min(1, 'Name this key.'), scopes: z.array(z.enum(['read', 'provider'])).min(1, 'Choose at least one permission.') }));
  return createApiKey(c.dev!, b.name, [...new Set(b.scopes)]);
});
on('DELETE', '/api-keys/:id', 'session', async (c) => {
  const d = await db(), [k] = await d.query('update api_keys set revoked_at = now() where id = $1 and developer_id = $2 and revoked_at is null returning id', [c.params[0], c.dev!.id]);
  if (!k) throw notFound('That API key');
  await audit(d.query, c.dev!.id, c.dev!.wallet, 'api_key_revoked', { id: k.id });
  return { ok: true };
});
/** For the wallet that runs Rovix. Everything it changes is a transaction it signs itself; this only shows. */
on('GET', '/admin', 'session', (c) => adminView(c.dev!));
on('DELETE', '/admin/problems/:code', 'session', async (c) => { if (!(await isAdmin(c.dev!.wallet))) throw new ApiError(403, 'not_admin', 'This page is for the wallet that runs Rovix.'); const q = (await db()).query; for (const { code } of await q('select code from problems')) if (code.split(':')[0] === c.params[0]) await settle(q, code); return { ok: true }; });
on('GET', '/audit', 'session', async (c) => ({ events: await (await db()).query('select action, detail, created_at as "createdAt" from audit_log where developer_id = $1 order by id desc limit 50', [c.dev!.id]) }));
on('POST', '/sessions/end-all', 'session', async (c) => { await (await db()).query('delete from sessions where developer_id = $1', [c.dev!.id]); c.cookies.push(`${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`); return { ok: true }; });
on('GET', '/assets', 'public', async () => ({ assets: SHARE_STOCKS.map(({ symbol, name, token, pool, feed }) => ({ symbol, name, address: token, pool, feed })), active: env().network.id === 8453 && !!env().protocol }));

// ------------------------------------------------------------------ dispatch

/**
 * Anyone may read what is public from their own web page, errors included. Only reading, and never
 * who is signed in or an agent's own answers. A browser never sends cookies along with this.
 */
const OPEN = { 'access-control-allow-origin': '*' };
/** What a browser asks before some requests from another site. */
function preflight(open: boolean) { return new Response(null, { status: 204, headers: open ? { ...OPEN, 'access-control-allow-methods': 'GET, OPTIONS', 'access-control-allow-headers': 'content-type', 'access-control-max-age': '86400' } : {} }); }

const cookie = (req: Request) => req.headers.get('cookie')?.split(/;\s*/).find((x) => x.startsWith(`${SESSION_COOKIE}=`))?.slice(SESSION_COOKIE.length + 1);

export async function handle(req: Request): Promise<Response> {
  const u = new URL(req.url); let open = false, read = false;
  try {
    let parts: string[]; try { parts = u.pathname.replace(/^\/api\/v1\/?/, '').split('/').filter(Boolean).map(decodeURIComponent); } catch { throw new ApiError(404, 'unknown_endpoint', 'There is no endpoint at this path.'); }
    const hits = routes.filter((r) => r.parts.length === parts.length && r.parts.every((p, i) => p.startsWith(':') || p === parts[i]));
    // Exact paths win over ones with a parameter.
    const asked = req.method === 'OPTIONS' ? 'GET' : req.method, r = hits.filter((x) => x.method === asked).sort((a, b) => a.parts.filter((p) => p[0] === ':').length - b.parts.filter((p) => p[0] === ':').length)[0];
    read = req.method === 'GET'; open = asked === 'GET' && !['session', 'agent'].includes(parts[0]) && (r ? r.auth === 'public' : !hits.length);
    if (req.method === 'OPTIONS') return preflight(open);
    if (!r) throw hits.length ? new ApiError(405, 'method_not_allowed', `Use ${hits.map((h) => h.method).join(' or ')} here.`) : new ApiError(404, 'unknown_endpoint', 'There is no endpoint at this path.');
    const c: Ctx = { req, url: u, params: parts.filter((_, i) => r.parts[i].startsWith(':')), body: req.method === 'GET' ? '' : await limited(req), ip: req.headers.get('x-real-ip') ?? req.headers.get('x-forwarded-for')?.split(',')[0].trim() ?? 'local', origin: ['auth', 'allow'].includes(parts[0]) ? ownOrigin(req) : originOf(req), cookies: [] };

    if (parts[0] !== 'health') await rateLimit(`ip:${c.ip}`, 3000, 60);
    if (parts[0] === 'auth') { if (req.method !== 'GET' && !fromHere(req)) throw new ApiError(403, 'wrong_origin', 'This request came from another site.'); await rateLimit(`auth:${c.ip}`, 30, 60); }
    if (r.auth === 'agent') { c.agent = await signedAgent(req.headers, req.method, u.pathname + u.search, c.body); await rateLimit(`agent:${c.agent.id}`, 1200, 60); }
    else if (r.auth !== 'public') {
      const bearer = /^Bearer (rvx_\w+_[\w-]+)$/.exec(req.headers.get('authorization') ?? '')?.[1];
      if (bearer) {
        if (r.auth === 'session') throw new ApiError(403, 'sign_in_required', 'API keys cannot do this. Sign in with the owner wallet.');
        c.dev = await keyDeveloper(bearer, r.auth);
      } else {
        if (req.method !== 'GET' && !fromHere(req)) throw new ApiError(403, 'wrong_origin', 'This request came from another site.');
        c.dev = (await sessionDeveloper(cookie(req))) ?? undefined;
        if (!c.dev) throw new ApiError(401, 'sign_in_required', 'Sign in with your wallet, or send an API key.');
      }
    }
    if (parts[0] === 'refunds') usdcCache = (await getContracts()).usdc;
    const out = await r.run(c);
    const res = out instanceof Response ? out : json(out, req.method === 'POST' && ['payment-requests', 'api-keys'].includes(parts[0]) ? 201 : 200);
    for (const k of c.cookies) res.headers.append('set-cookie', k);
    if (open) res.headers.set('access-control-allow-origin', '*');
    return res;
  } catch (e) {
    // "Sign in first" says nothing about anyone, so whoever is building against this may read it.
    const seen: Record<string, string> = open || (read && e instanceof ApiError && e.status === 401) ? OPEN : {};
    if (e instanceof ApiError) return json({ error: { code: e.code, message: e.message, ...e.detail } }, e.status, e.status === 429 ? { ...seen, 'retry-after': String(e.detail?.retryAfter ?? 60) } : seen);
    if (e instanceof NotReady || e instanceof NotDeployed) return json({ error: { code: 'not_set_up', message: 'This Rovix deployment is not connected yet.', missing: missingSetup() } }, 503, seen);
    if (e instanceof WrongDatabase) return json({ error: { code: 'wrong_database', message: e.message } }, 503, seen);
    const id = newId('err', 8);
    console.error(id, req.method, u.pathname, e);
    return json({ error: { code: 'internal_error', message: `Something went wrong on our side. Quote ${id} if it keeps happening.` } }, 500, seen);
  }
}
export async function limited(req: Request, most = 64_000) {
  const t = await req.text();
  if (t.length > most) throw new ApiError(413, 'too_large', 'The request body is too large.');
  return t;
}
